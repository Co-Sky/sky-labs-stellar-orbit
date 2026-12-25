import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import {
  buildInvoiceMemo,
  decodePaymentRequiredHeader,
  encodePaymentRequiredHeader,
  formatWwwAuthenticate,
  stroopsToXlm,
  X402ChallengeStore,
  xlmToStroops,
} from '../src/x402/protocol.js';
import { AgentSpendPolicyEngine } from '../src/agent/policy.js';
import { OrbitPayAgentClient } from '../src/agent/client.js';
import { createOrbitPayApp } from '../src/app.js';
import { runSiteAudit, runVerifyQuote } from '../src/services/endpoints.js';
import type { PaymentVerifier } from '../src/stellar/verifier.js';
import type { X402Challenge } from '../src/types.js';

describe('x402 Protocol & Stroop Arithmetic', () => {
  it('converts XLM <-> stroops with exact BigInt precision (no float drift)', () => {
    expect(xlmToStroops('0.1')).toBe(1_000_000n);
    expect(xlmToStroops('0.25')).toBe(2_500_000n);
    expect(xlmToStroops('1.0000001')).toBe(10_000_001n);
    expect(stroopsToXlm(10_000_001n)).toBe('1.0000001');
    expect(stroopsToXlm(0n)).toBe('0.0000000');
    expect(() => xlmToStroops('-1')).toThrow();
    expect(() => xlmToStroops('1.12345678')).toThrow();
  });

  it('builds <=28 byte Stellar text memos and round-trips X-Payment-Required headers', () => {
    const store = new X402ChallengeStore();
    const merchant = Keypair.random();
    const challenge = store.issueChallenge({
      endpoint: '/api/v1/verify-quote',
      method: 'POST',
      destination: merchant.publicKey(),
      amountXlm: '0.10',
      description: 'Quote attestation',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      networkPassphrase: 'Test SDF Network ; September 2015',
    });

    expect(Buffer.byteLength(challenge.memo, 'utf8')).toBeLessThanOrEqual(28);
    expect(challenge.memo).toBe(buildInvoiceMemo(challenge.challengeId));
    expect(formatWwwAuthenticate(challenge)).toContain(`destination="${merchant.publicKey()}"`);

    const encoded = encodePaymentRequiredHeader(challenge);
    const decoded = decodePaymentRequiredHeader(encoded);
    expect(decoded).toEqual(challenge);
  });
});

describe('AgentSpendPolicyEngine Guardrails', () => {
  function makeChallenge(overrides?: Partial<X402Challenge>): X402Challenge {
    return {
      version: 'x402/1.0',
      scheme: 'stellar-xlm-exact',
      network: 'stellar:testnet',
      networkPassphrase: 'Test SDF Network ; September 2015',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      challengeId: 'orb_test1234',
      endpoint: '/api/v1/audit-site',
      method: 'POST',
      destination: Keypair.random().publicKey(),
      asset: 'XLM',
      amountXlm: '0.2500000',
      amountStroops: '2500000',
      memo: 'x402:orbtest1234',
      description: 'Test',
      issuedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ...overrides,
    };
  }

  it('approves valid calls within per-call and daily caps', () => {
    const engine = new AgentSpendPolicyEngine({
      maxPerCallXlm: '1.0',
      dailyBudgetXlm: '5.0',
      allowedEndpoints: ['/api/v1/audit-site'],
    });

    const evalRes = engine.evaluate(makeChallenge({ amountXlm: '0.2500000' }));
    expect(evalRes.approved).toBe(true);
    expect(evalRes.remainingDailyBudgetXlm).toBe('4.7500000');
  });

  it('blocks calls exceeding per-call cap, daily cap, endpoint allowlist, recipient allowlist, or expired challenge', () => {
    const trustedMerchant = Keypair.random().publicKey();
    const engine = new AgentSpendPolicyEngine({
      maxPerCallXlm: '1.0',
      dailyBudgetXlm: '1.2',
      allowedEndpoints: ['/api/v1/audit-site'],
      allowedRecipients: [trustedMerchant],
      enforceExpiry: true,
    });

    expect(
      engine.evaluate(makeChallenge({ destination: trustedMerchant, amountXlm: '1.5000000' }))
        .ruleTriggered,
    ).toBe('EXCEEDS_PER_CALL_CAP');

    expect(
      engine.evaluate(makeChallenge({ destination: trustedMerchant, endpoint: '/api/v1/deep-research' }))
        .ruleTriggered,
    ).toBe('ENDPOINT_NOT_ALLOWED');

    expect(engine.evaluate(makeChallenge()).ruleTriggered).toBe('RECIPIENT_NOT_ALLOWED');

    expect(
      engine.evaluate(
        makeChallenge({
          destination: trustedMerchant,
          expiresAt: new Date(Date.now() - 5000).toISOString(),
        }),
      ).ruleTriggered,
    ).toBe('CHALLENGE_EXPIRED');

    // Record 1.00 XLM spent in last 24h -> remaining daily budget is 0.20 XLM
    engine.recordReceipt({
      id: 'rec_1',
      timestamp: new Date().toISOString(),
      endpoint: '/api/v1/audit-site',
      method: 'POST',
      status: 'PAID_AND_UNLOCKED',
      challengeId: 'orb_prev',
      amountXlm: '1.0000000',
      amountStroops: '10000000',
      destination: trustedMerchant,
      memo: 'x402:prev',
      policyEvaluation: {
        approved: true,
        reason: 'ok',
        requestedXlm: '1.0000000',
        spentLast24hXlm: '0.0000000',
        remainingDailyBudgetXlm: '0.2000000',
      },
      txHash: 'a'.repeat(64),
      ledger: 12345,
      latencyMs: 500,
    });

    const dailyBlocked = engine.evaluate(
      makeChallenge({ destination: trustedMerchant, amountXlm: '0.2500000' }),
    );
    expect(dailyBlocked.approved).toBe(false);
    expect(dailyBlocked.ruleTriggered).toBe('EXCEEDS_DAILY_BUDGET');
  });
});

describe('Metered Endpoint Utilities & Security', () => {
  it('signs and verifies Ed25519 quote attestations with Stellar Keypair', () => {
    const merchant = Keypair.random();
    const attestation = runVerifyQuote(
      { vendor: 'sky-labs', task: 'audit', quotedPriceXlm: '0.1000000', slaSeconds: 10 },
      merchant,
    );
    expect(attestation.signatureVerifiedLocally).toBe(true);
    const digest = Buffer.from(attestation.sha256DigestHex, 'hex');
    const sig = Buffer.from(attestation.signatureBase64, 'base64');
    expect(Keypair.fromPublicKey(attestation.merchantPublicKey).verify(digest, sig)).toBe(true);
  });

  it('enforces SSRF protection on private/localhost audit targets and scores inline HTML accurately', async () => {
    await expect(runSiteAudit({ url: 'http://127.0.0.1:8080/secret' })).rejects.toThrow(
      /SSRF protection/i,
    );
    const report = await runSiteAudit({
      html: '<!doctype html><html lang="en"><head><title>Good</title><meta name="description" content="desc"><meta name="viewport" content="width=device-width"></head><body><main><h1>Hello</h1></main></body></html>',
    });
    expect(report.score).toBe(100);
    expect(report.grade).toBe('A');
  });
});

describe('End-to-End Express x402 Gateway + Autonomous Agent Integration', () => {
  it('executes 402 -> Policy Approval -> Payment -> Verify -> 200, blocks over-cap, and rejects replay with 409', async () => {
    const merchant = Keypair.random();
    const agent = Keypair.random();
    const ledgerTxs = new Map<
      string,
      { destination: string; amountXlm: string; memo: string; source: string; ledger: number }
    >();

    const mockVerifier: PaymentVerifier = {
      async verifyPayment(txHash, challenge) {
        const tx = ledgerTxs.get(txHash);
        if (!tx) return { valid: false, reason: 'Transaction not found' };
        if (tx.memo !== challenge.memo) return { valid: false, reason: 'Memo mismatch' };
        if (tx.destination !== challenge.destination) return { valid: false, reason: 'Wrong recipient' };
        if (xlmToStroops(tx.amountXlm) < BigInt(challenge.amountStroops)) {
          return { valid: false, reason: 'Insufficient amount' };
        }
        return {
          valid: true,
          proof: {
            txHash,
            ledger: tx.ledger,
            sourceAccount: tx.source,
            destinationAccount: tx.destination,
            amountXlm: tx.amountXlm,
            amountStroops: xlmToStroops(tx.amountXlm).toString(),
            memo: tx.memo,
            createdAt: new Date().toISOString(),
            explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
          },
        };
      },
    };

    const policyEngine = new AgentSpendPolicyEngine({
      maxPerCallXlm: '1.0000000',
      dailyBudgetXlm: '5.0000000',
      allowedEndpoints: ['/api/v1/verify-quote', '/api/v1/deep-research'],
    });

    const agentClient = new OrbitPayAgentClient({
      keypair: agent,
      policyEngine,
      paymentSubmitter: async ({ destination, amountXlm, memo, senderKeypair }) => {
        const txHash = crypto.randomBytes(32).toString('hex');
        const ledger = 6_439_500;
        ledgerTxs.set(txHash, {
          destination,
          amountXlm,
          memo,
          source: senderKeypair.publicKey(),
          ledger,
        });
        return {
          txHash,
          ledger,
          sourceAccount: senderKeypair.publicKey(),
          destination,
          amountXlm,
          memo,
          feePaidStroops: '100',
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
        };
      },
    });

    let baseUrl = '';
    const { app } = createOrbitPayApp({
      merchantKeypair: merchant,
      agentClient,
      verifier: mockVerifier,
      getSelfBaseUrl: () => baseUrl,
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // 1. Happy path: paid verify-quote call
      const paidRes = await agentClient.callMeteredEndpoint(baseUrl, '/api/v1/verify-quote', {
        method: 'POST',
        body: { vendor: 'test-vendor', task: 'integration-check' },
      });
      expect(paidRes.ok).toBe(true);
      expect(paidRes.httpStatus).toBe(200);
      expect(paidRes.receipt?.proof.txHash).toHaveLength(64);
      expect(ledgerTxs.size).toBe(1);

      // 2. Policy guardrail blocks 5.00 XLM deep-research call BEFORE submitting any tx
      const blockedRes = await agentClient.callMeteredEndpoint(baseUrl, '/api/v1/deep-research', {
        method: 'POST',
        body: { topic: 'over-cap test' },
      });
      expect(blockedRes.ok).toBe(false);
      expect(blockedRes.blockedByPolicy).toBe(true);
      expect(blockedRes.policyEvaluation?.ruleTriggered).toBe('EXCEEDS_PER_CALL_CAP');
      expect(ledgerTxs.size).toBe(1); // Zero extra tx submitted!

      // 3. Replay attack with the already-redeemed txHash is rejected with HTTP 409
      const replayRes = await agentClient.testReplayAttack(baseUrl, '/api/v1/verify-quote', {
        method: 'POST',
        txHash: paidRes.receipt!.proof.txHash,
        challengeId: paidRes.receipt!.challengeId,
      });
      expect(replayRes.httpStatus).toBe(409);
      expect(replayRes.rejected).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
