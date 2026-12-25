import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_HORIZON_URL,
  DEFAULT_NETWORK_PASSPHRASE,
  getExplorerAccountUrl,
  loadOrCreateWallet,
} from './stellar/network.js';
import { AgentSpendPolicyEngine } from './agent/policy.js';
import { OrbitPayAgentClient } from './agent/client.js';
import { createOrbitPayApp } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_DIR = path.resolve(__dirname, '../.orbitpay-state');

const PORT = Number(process.env.PORT ?? 3402);

const merchantWallet = loadOrCreateWallet(
  path.join(STATE_DIR, 'merchant-wallet.json'),
  process.env.MERCHANT_SECRET_KEY,
);
const agentWallet = loadOrCreateWallet(
  path.join(STATE_DIR, 'agent-wallet.json'),
  process.env.AGENT_SECRET_KEY,
);

const policyEngine = new AgentSpendPolicyEngine(
  {
    maxPerCallXlm: process.env.AGENT_MAX_PER_CALL_XLM ?? '1.0000000',
    dailyBudgetXlm: process.env.AGENT_DAILY_BUDGET_XLM ?? '5.0000000',
  },
  path.join(STATE_DIR, 'agent-receipts.json'),
);

const agentClient = new OrbitPayAgentClient({
  keypair: agentWallet.keypair,
  policyEngine,
  horizonUrl: DEFAULT_HORIZON_URL,
  networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
});

let boundPort = PORT;
const { app } = createOrbitPayApp({
  merchantKeypair: merchantWallet.keypair,
  agentClient,
  horizonUrl: DEFAULT_HORIZON_URL,
  friendbotUrl: DEFAULT_FRIENDBOT_URL,
  networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  getSelfBaseUrl: () => `http://127.0.0.1:${boundPort}`,
});

const server = app.listen(PORT, '0.0.0.0', () => {
  const addr = server.address() as AddressInfo | null;
  boundPort = addr?.port ?? PORT;

  console.log('\n================================================================');
  console.log('  OrbitPay x402 — Autonomous Agent Micro-Payments on Stellar');
  console.log('================================================================');
  console.log(`  Dashboard & API : http://localhost:${boundPort}`);
  console.log(`  x402 Discovery  : http://localhost:${boundPort}/.well-known/x402.json`);
  console.log(`  Stellar Network : Testnet (${DEFAULT_HORIZON_URL})`);
  console.log(`  Merchant Wallet : ${merchantWallet.keypair.publicKey()} (${merchantWallet.source})`);
  console.log(`    Explorer      : ${getExplorerAccountUrl(merchantWallet.keypair.publicKey())}`);
  console.log(`  Agent Wallet    : ${agentWallet.keypair.publicKey()} (${agentWallet.source})`);
  console.log(`    Explorer      : ${getExplorerAccountUrl(agentWallet.keypair.publicKey())}`);
  console.log('================================================================\n');
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`\nShutting down OrbitPay x402 Gateway (${signal})...`);
    server.close(() => process.exit(0));
  });
}
