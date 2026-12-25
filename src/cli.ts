import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_HORIZON_URL,
  DEFAULT_NETWORK_PASSPHRASE,
  fundAccountWithFriendbot,
  getNativeBalance,
  loadOrCreateWallet,
} from './stellar/network.js';
import { AgentSpendPolicyEngine } from './agent/policy.js';
import { OrbitPayAgentClient } from './agent/client.js';
import { ENDPOINT_CATALOG } from './services/endpoints.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_DIR = path.resolve(__dirname, '../.orbitpay-state');

function printHelp(): void {
  console.log(`
OrbitPay x402 Autonomous Agent CLI (Stellar Testnet)

Usage:
  npm run agent -- status
  npm run agent -- fund
  npm run agent -- call <endpoint> [--gateway http://127.0.0.1:3402] [--max-xlm 1.0] [--daily-xlm 5.0] [--allow-all] [--body '{"url":"https://stellar.org"}']

Available metered endpoints:
${ENDPOINT_CATALOG.map((e) => `  ${e.method.padEnd(4)} ${e.path.padEnd(22)} ${e.priceXlm} XLM  — ${e.description}`).join('\n')}
`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  const agentWallet = loadOrCreateWallet(
    path.join(STATE_DIR, 'agent-wallet.json'),
    process.env.AGENT_SECRET_KEY,
  );

  if (command === 'status') {
    const balance = await getNativeBalance(agentWallet.keypair.publicKey(), DEFAULT_HORIZON_URL);
    const engine = new AgentSpendPolicyEngine(undefined, path.join(STATE_DIR, 'agent-receipts.json'));
    console.log(
      JSON.stringify(
        {
          walletSource: agentWallet.source,
          account: balance,
          policy: engine.getPolicy(),
          budget: engine.getBudgetSummary(),
          recentReceipts: engine.getReceipts(5),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'fund') {
    console.log(`Requesting Stellar Testnet Friendbot funding for ${agentWallet.keypair.publicKey()}...`);
    const result = await fundAccountWithFriendbot(agentWallet.keypair.publicKey(), {
      horizonUrl: DEFAULT_HORIZON_URL,
      friendbotUrl: DEFAULT_FRIENDBOT_URL,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'call') {
    const endpoint = args[1];
    if (!endpoint) {
      console.error('Error: missing <endpoint> argument (e.g. /api/v1/stellar-pulse)');
      process.exit(1);
    }

    const gatewayUrl = getFlagValue(args, '--gateway') ?? `http://127.0.0.1:${process.env.PORT ?? 3402}`;
    const maxPerCallXlm = getFlagValue(args, '--max-xlm') ?? '1.0000000';
    const dailyBudgetXlm = getFlagValue(args, '--daily-xlm') ?? '5.0000000';
    const allowAll = args.includes('--allow-all');
    const bodyArg = getFlagValue(args, '--body');

    const catalogItem = ENDPOINT_CATALOG.find((e) => e.path === endpoint);
    const method = catalogItem?.method ?? (bodyArg ? 'POST' : 'GET');
    const parsedBody = bodyArg ? (JSON.parse(bodyArg) as Record<string, unknown>) : catalogItem?.sampleBody;

    const policyEngine = new AgentSpendPolicyEngine(
      {
        maxPerCallXlm,
        dailyBudgetXlm,
        ...(allowAll ? { allowedEndpoints: ['*'] } : {}),
      },
      path.join(STATE_DIR, 'agent-receipts.json'),
    );

    const client = new OrbitPayAgentClient({
      keypair: agentWallet.keypair,
      policyEngine,
      horizonUrl: DEFAULT_HORIZON_URL,
      networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    });

    const result = await client.callMeteredEndpoint(gatewayUrl, endpoint, {
      method,
      body: parsedBody,
    });

    console.log('\n--- Autonomous x402 Execution Trace ---');
    for (const step of result.trace) {
      console.log(`  [${step.step}] (${step.phase}) ${step.title} — ${step.detail}`);
    }
    console.log('\n--- Result Summary ---');
    console.log(
      JSON.stringify(
        {
          ok: result.ok,
          httpStatus: result.httpStatus,
          blockedByPolicy: result.blockedByPolicy,
          latencyMs: result.latencyMs,
          txHash: result.receipt?.proof.txHash,
          explorerUrl: result.receipt?.proof.explorerUrl,
          error: result.error,
          payload: result.payload,
        },
        null,
        2,
      ),
    );

    if (!result.ok) {
      process.exit(2);
    }
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exit(1);
}

main().catch((err: unknown) => {
  console.error('CLI Error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
