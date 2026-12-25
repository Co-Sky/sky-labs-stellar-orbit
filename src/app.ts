import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Request, type Response } from 'express';
import type { Keypair } from '@stellar/stellar-sdk';
import { z } from 'zod';
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_HORIZON_URL,
  DEFAULT_NETWORK_PASSPHRASE,
  fundAccountWithFriendbot,
  getExplorerAccountUrl,
  getNativeBalance,
} from './stellar/network.js';
import { HorizonPaymentVerifier, type PaymentVerifier } from './stellar/verifier.js';
import { X402ChallengeStore } from './x402/protocol.js';
import { requireX402Payment } from './x402/middleware.js';
import {
  ENDPOINT_CATALOG,
  runDeepResearch,
  runSiteAudit,
  runStellarPulse,
  runVerifyQuote,
} from './services/endpoints.js';
import type { OrbitPayAgentClient } from './agent/client.js';
import type { X402Receipt } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateOrbitPayAppOptions {
  merchantKeypair: Keypair;
  agentClient: OrbitPayAgentClient;
  horizonUrl?: string;
  friendbotUrl?: string;
  networkPassphrase?: string;
  verifier?: PaymentVerifier;
  store?: X402ChallengeStore;
  /** Base URL used by the embedded dashboard when triggering server-side autonomous agent calls */
  getSelfBaseUrl: () => string;
}

const policyUpdateSchema = z.object({
  maxPerCallXlm: z.string().min(1).optional(),
  dailyBudgetXlm: z.string().min(1).optional(),
  allowedEndpoints: z.array(z.string()).optional(),
  allowedRecipients: z.array(z.string()).optional(),
  enforceExpiry: z.boolean().optional(),
});

const agentRunSchema = z.object({
  endpoint: z.enum([
    '/api/v1/audit-site',
    '/api/v1/stellar-pulse',
    '/api/v1/verify-quote',
    '/api/v1/deep-research',
  ]),
  body: z.record(z.unknown()).optional(),
});

const replayTestSchema = z.object({
  endpoint: z.string().min(1),
  method: z.enum(['GET', 'POST']),
  txHash: z.string().min(10),
  challengeId: z.string().min(4),
});

export function createOrbitPayApp(options: CreateOrbitPayAppOptions): {
  app: Express;
  store: X402ChallengeStore;
} {
  const horizonUrl = options.horizonUrl ?? DEFAULT_HORIZON_URL;
  const friendbotUrl = options.friendbotUrl ?? DEFAULT_FRIENDBOT_URL;
  const networkPassphrase = options.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
  const store = options.store ?? new X402ChallengeStore();
  const verifier = options.verifier ?? new HorizonPaymentVerifier({ horizonUrl });
  const merchantPublicKey = options.merchantKeypair.publicKey();

  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Serve interactive Judge Dashboard from public/
  const publicDir = path.resolve(__dirname, '../public');
  app.use(express.static(publicDir));

  // Health & Protocol Discovery
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'orbitpay-x402-gateway',
      network: 'stellar:testnet',
      horizonUrl,
      merchantPublicKey,
      agentPublicKey: options.agentClient.publicKey,
      gatewayStats: store.getStats(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/.well-known/x402.json', (_req: Request, res: Response) => {
    res.json({
      protocol: 'x402/1.0',
      scheme: 'stellar-xlm-exact',
      network: 'stellar:testnet',
      networkPassphrase,
      horizonUrl,
      merchantPublicKey,
      merchantExplorerUrl: getExplorerAccountUrl(merchantPublicKey),
      endpoints: ENDPOINT_CATALOG,
    });
  });

  // ---------------------------------------------------------------------------
  // METERED x402 API ENDPOINTS (Protected by real Stellar Testnet Horizon proofs)
  // ---------------------------------------------------------------------------
  const gate = (priceXlm: string, description: string) =>
    requireX402Payment({
      priceXlm,
      description,
      destination: merchantPublicKey,
      horizonUrl,
      networkPassphrase,
      store,
      verifier,
    });

  app.post(
    '/api/v1/audit-site',
    gate('0.2500000', 'Web security, SEO, and accessibility audit'),
    async (req: Request, res: Response) => {
      try {
        const report = await runSiteAudit(req.body);
        res.json({
          service: 'orbitpay/audit-site',
          x402Receipt: res.locals.x402Receipt as X402Receipt,
          data: report,
        });
      } catch (err: unknown) {
        res.status(400).json({
          error: 'audit_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.get(
    '/api/v1/stellar-pulse',
    gate('0.1500000', 'Live Stellar Testnet ledger & fee telemetry'),
    async (_req: Request, res: Response) => {
      try {
        const pulse = await runStellarPulse(horizonUrl);
        res.json({
          service: 'orbitpay/stellar-pulse',
          x402Receipt: res.locals.x402Receipt as X402Receipt,
          data: pulse,
        });
      } catch (err: unknown) {
        res.status(502).json({
          error: 'stellar_pulse_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    '/api/v1/verify-quote',
    gate('0.1000000', 'Cryptographically signed Ed25519 merchant quote attestation'),
    (req: Request, res: Response) => {
      try {
        const attestation = runVerifyQuote(req.body, options.merchantKeypair);
        res.json({
          service: 'orbitpay/verify-quote',
          x402Receipt: res.locals.x402Receipt as X402Receipt,
          data: attestation,
        });
      } catch (err: unknown) {
        res.status(400).json({
          error: 'quote_attestation_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    '/api/v1/deep-research',
    gate('5.0000000', 'High-cost deep synthesis endpoint (5.00 XLM)'),
    (req: Request, res: Response) => {
      try {
        const result = runDeepResearch(req.body);
        res.json({
          service: 'orbitpay/deep-research',
          x402Receipt: res.locals.x402Receipt as X402Receipt,
          data: result,
        });
      } catch (err: unknown) {
        res.status(400).json({
          error: 'deep_research_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // INTERACTIVE JUDGE DASHBOARD & AGENT CONTROL PLANE (/demo/*)
  // ---------------------------------------------------------------------------
  app.get('/demo/state', async (_req: Request, res: Response) => {
    try {
      const [agentBalance, merchantBalance] = await Promise.all([
        getNativeBalance(options.agentClient.publicKey, horizonUrl).catch(() => ({
          publicKey: options.agentClient.publicKey,
          exists: false,
          balanceXlm: '0.0000000',
          explorerUrl: getExplorerAccountUrl(options.agentClient.publicKey),
        })),
        getNativeBalance(merchantPublicKey, horizonUrl).catch(() => ({
          publicKey: merchantPublicKey,
          exists: false,
          balanceXlm: '0.0000000',
          explorerUrl: getExplorerAccountUrl(merchantPublicKey),
        })),
      ]);

      res.json({
        network: 'stellar:testnet',
        horizonUrl,
        wallets: {
          agent: agentBalance,
          merchant: merchantBalance,
        },
        policy: options.agentClient.policyEngine.getPolicy(),
        budget: options.agentClient.policyEngine.getBudgetSummary(),
        receipts: options.agentClient.policyEngine.getReceipts(30),
        endpoints: ENDPOINT_CATALOG,
        gatewayStats: store.getStats(),
      });
    } catch (err: unknown) {
      res.status(500).json({
        error: 'state_fetch_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/demo/fund', async (_req: Request, res: Response) => {
    try {
      const [agentFund, merchantFund] = await Promise.all([
        fundAccountWithFriendbot(options.agentClient.publicKey, { horizonUrl, friendbotUrl }),
        fundAccountWithFriendbot(merchantPublicKey, { horizonUrl, friendbotUrl }),
      ]);
      res.json({
        ok: true,
        agent: agentFund,
        merchant: merchantFund,
      });
    } catch (err: unknown) {
      res.status(502).json({
        ok: false,
        error: 'friendbot_funding_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/demo/policy', (req: Request, res: Response) => {
    try {
      const parsed = policyUpdateSchema.parse(req.body ?? {});
      const updated = options.agentClient.policyEngine.updatePolicy(parsed);
      res.json({
        ok: true,
        policy: updated,
        budget: options.agentClient.policyEngine.getBudgetSummary(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        ok: false,
        error: 'invalid_policy',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/demo/agent-call', async (req: Request, res: Response) => {
    try {
      const parsed = agentRunSchema.parse(req.body ?? {});
      const catalogItem = ENDPOINT_CATALOG.find((e) => e.path === parsed.endpoint);
      if (!catalogItem) {
        res.status(404).json({ ok: false, error: 'Unknown endpoint' });
        return;
      }

      const result = await options.agentClient.callMeteredEndpoint(
        options.getSelfBaseUrl(),
        catalogItem.path,
        {
          method: catalogItem.method,
          body: parsed.body ?? catalogItem.sampleBody,
        },
      );

      res.json({
        ...result,
        budget: options.agentClient.policyEngine.getBudgetSummary(),
        receipts: options.agentClient.policyEngine.getReceipts(30),
      });
    } catch (err: unknown) {
      res.status(400).json({
        ok: false,
        error: 'agent_call_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/demo/test-replay', async (req: Request, res: Response) => {
    try {
      const parsed = replayTestSchema.parse(req.body ?? {});
      const result = await options.agentClient.testReplayAttack(
        options.getSelfBaseUrl(),
        parsed.endpoint,
        {
          method: parsed.method,
          txHash: parsed.txHash,
          challengeId: parsed.challengeId,
        },
      );
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({
        ok: false,
        error: 'replay_test_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return { app, store };
}
