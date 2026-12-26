# OrbitPay x402 — Autonomous AI Agent Micro-Payments & Spend-Policy Firewall on Stellar

> **Built by SKY Labs (SKY Co.) for *Stellar Hacks: Full Orbit* (December 2026)**  
> Native **HTTP 402 (`x402`)** metered API payments + pre-sign **Spend-Policy Guardrails** running live on **Stellar Testnet**.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Network: Stellar Testnet](https://img.shields.io/badge/Stellar-Testnet%20Live-10b981)](https://horizon-testnet.stellar.org)
[![SDK: @stellar/stellar-sdk v17](https://img.shields.io/badge/%40stellar%2Fstellar--sdk-17.5.0-6366f1)](https://github.com/stellar/js-stellar-sdk)
[![Demo Video: YouTube 1080p](https://img.shields.io/badge/Demo%20Video-Watch%2060s%201080p-ef4444)](https://www.youtube.com/watch?v=Ls3nLkeVICU)
[![DoraHacks BUIDL](https://img.shields.io/badge/DoraHacks-BUIDL%20%2356630-f97316)](https://dorahacks.io/build/56630)

### Watch the 60-Second Live Testnet Demo (1080p)

[![Watch OrbitPay x402 60s Live Stellar Testnet Demo](https://i.ytimg.com/vi/Ls3nLkeVICU/hqdefault.jpg)](https://www.youtube.com/watch?v=Ls3nLkeVICU)

> **Live Demo Settlement Proof (Recorded in Video):** `0.15 XLM` settled live on Stellar Testnet Ledger `#6448684` — [`58ddeca2ca6eac…`](https://stellar.expert/explorer/testnet/tx/58ddeca2ca6eac65762c0fcb278d2ca6c52f1a9f91d5e3fda130b82d75c7e43d) · Full DoraHacks BUIDL: [`dorahacks.io/build/56630`](https://dorahacks.io/build/56630)

---

## Why OrbitPay x402?

AI agents now have wallets—but today's API economy still assumes humans signing up for credit cards, OAuth portals, and monthly SaaS tiers. Meanwhile, giving an autonomous agent an unrestricted crypto wallet exposes operators to prompt-injection drains and runaway loops.

**OrbitPay x402** solves both sides on **Stellar** (~5s finality, 100-stroop / `0.00001 XLM` base fee):

1. **For API Providers (Merchants):** Drop `requireX402Payment(...)` onto any Express route to monetize micro-endpoints per call (`0.10–0.25 XLM`) with zero API keys, zero credit card minimums, live **Horizon on-chain settlement verification**, and atomic **replay-attack rejection (`HTTP 409 Conflict`)**.
2. **For AI Agent Operators:** Give autonomous agents a Stellar wallet wrapped in **`AgentSpendPolicyEngine`**—a local pre-sign firewall enforcing exact BigInt stroop caps (`maxPerCallXlm`, rolling 24h `dailyBudgetXlm`, `allowedEndpoints`, `allowedRecipients`, challenge expiry) *before* a single stroop leaves the wallet.

---

## Live Stellar Testnet Proof (Verified Dec 25, 2026)

Every transaction below was executed live on **Stellar Testnet** (`https://horizon-testnet.stellar.org`) by running `npm run verify:testnet` (full JSON audit saved in [`testnet-verification-report.json`](./testnet-verification-report.json)):

- **Merchant Wallet:** [`GDBPNLWDB75A4NUTHPOSL3KMLCXA6KMS6XMXHW6ZREOIKGX2SJTCZNVP`](https://stellar.expert/explorer/testnet/account/GDBPNLWDB75A4NUTHPOSL3KMLCXA6KMS6XMXHW6ZREOIKGX2SJTCZNVP)  
  - Friendbot Funding Tx: [`68e149c0429431...`](https://stellar.expert/explorer/testnet/tx/68e149c0429431d768175b93c7a7dc6523f7088439e5d18eed966053a6414708)  
  - Verified On-Chain Balance Delta: **`+0.5000000 XLM`** (`10000.0000000` → `10000.5000000 XLM`)
- **Autonomous Agent Wallet:** [`GDS3SHIMV3EE7GHWWUELKHQT3SKGALHDUIVWDCRPKQII5XLJXG6DZHA6`](https://stellar.expert/explorer/testnet/account/GDS3SHIMV3EE7GHWWUELKHQT3SKGALHDUIVWDCRPKQII5XLJXG6DZHA6)  
  - Friendbot Funding Tx: [`5002e24d179add...`](https://stellar.expert/explorer/testnet/tx/5002e24d179addcc06a4255a69871bd1bf15c40170fd2beb3f8ec307e36d2eca)  
  - Final Balance: `9999.4999700 XLM` (`0.5000000 XLM` paid to merchant + `0.0000300 XLM` total network fees across 3 ledgers)

| # | Metered Endpoint | Price | Stellar Memo (Invoice Binding) | Ledger | End-to-End Latency | Live Stellar Expert Proof |
| :-: | :--- | :---: | :--- | :---: | :---: | :--- |
| 1 | `POST /api/v1/verify-quote` | `0.10 XLM` | `x402:orbcee7bae507c421e5` | `#6439372` | `3,399 ms` | [`7ff7a17abd1983…`](https://stellar.expert/explorer/testnet/tx/7ff7a17abd198366603f23e1b7d0686eaa1e54917e4816f6b542223f4ebc8af6) |
| 2 | `GET /api/v1/stellar-pulse` | `0.15 XLM` | `x402:orb3aa276ddd9f78893` | `#6439373` | `6,634 ms` | [`20fda556055180…`](https://stellar.expert/explorer/testnet/tx/20fda5560551807e89bc7146d33289f9ebebd8cd3a973a5d06acc0377bd1515e) |
| 3 | `POST /api/v1/audit-site` | `0.25 XLM` | `x402:orbf4dadce1d1a42f56` | `#6439374` | `4,120 ms` | [`014a5e33969ab2…`](https://stellar.expert/explorer/testnet/tx/014a5e33969ab2e2a8c8c01a48eaade0e9efa1f49436176f92abc24328fcb88d) |

**Live Security Checks Passed in the Same Run:**
- **Endpoint Allowlist Guardrail:** Blocked `POST /api/v1/deep-research` (`5.00 XLM`) with `ENDPOINT_NOT_ALLOWED` — **0 XLM spent**.
- **Per-Call Cap Guardrail:** After allowlisting `/api/v1/deep-research`, blocked `5.00 XLM > 1.00 XLM` cap with `EXCEEDS_PER_CALL_CAP` — **0 XLM spent**.
- **Replay Attack Protection:** Re-submitting confirmed tx `7ff7a17a…` returned **`HTTP 409 Conflict` (`replay_detected`)**.

---

## Quick Start (One Command)

Prerequisites: **Node.js ≥ 20** and internet access to Stellar Testnet (`horizon-testnet.stellar.org`, `friendbot.stellar.org`).

```bash
npm install && npm start
```

Open **`http://localhost:3402`** in your browser to use the **Live Judge Dashboard**:

1. Click **"1. Fund Agent & Merchant Wallets (Friendbot)"** to auto-fund both Stellar Testnet wallets with 10,000 Testnet XLM.
2. Adjust **"2. Save Spend Policy Guardrails"** (`maxPerCallXlm`, `dailyBudgetXlm`, endpoint allowlist).
3. Click **"3. Run Autonomous x402 Paid Call"** (or **"Test Policy Firewall Block"**) and inspect the live `402 → Policy Check → Stellar Testnet Tx → Horizon Verify → 200 OK` trace with clickable Stellar Expert links and 1-click **Replay Attack (409)** testing.

### Run Live Testnet Verification (One Command)

```bash
npm run verify:testnet
```

Spins up an ephemeral gateway with fresh Stellar Testnet wallets, funds both via Friendbot, settles 3 real x402 calls on-chain, tests policy blocks and replay rejection, verifies the exact `+0.5000000 XLM` merchant balance delta, and writes `testnet-verification-report.json`.

### Run Autonomous Agent CLI

```bash
# Fund the persistent local agent wallet on Stellar Testnet
npm run agent -- fund

# Check live balance, spend policy, and recent receipts
npm run agent -- status

# Call a metered x402 endpoint autonomously (requires `npm start` running)
npm run agent -- call /api/v1/stellar-pulse --max-xlm 1.0 --daily-xlm 5.0
npm run agent -- call /api/v1/verify-quote --body '{"vendor":"sky-labs","task":"audit","quotedPriceXlm":"0.1000000","slaSeconds":10}'
```

### Run Unit & Integration Tests

```bash
npm run typecheck && npm test
```

---

## Protocol Architecture

```
Autonomous AI Agent                       OrbitPay x402 Gateway                  Stellar Testnet (Horizon)
───────────────────                       ─────────────────────                  ─────────────────────────
1. GET /api/v1/stellar-pulse ───────────► Unpaid request
                                          Issues unique challengeId + 28B memo
2. ◄───────────────────────────────────── HTTP 402 Payment Required
   Headers: WWW-Authenticate: x402 ...    (destination, amountXlm, memo, expiry)
            X-Payment-Required: <b64url>

3. Local Spend-Policy Firewall
   - Check endpoint allowlist
   - Check recipient allowlist
   - Check maxPerCallXLM (BigInt stroops)
   - Check rolling 24h dailyBudgetXLM
   - Check challenge expiry
   [If violated -> BLOCK, 0 XLM spent!]

4. Sign & submit native XLM Payment ───────────────────────────────────────────► Ledger confirms txHash
   (Memo.text = "x402:<challengeId>") ◄───────────────────────────────────────── Returns txHash + ledger #

5. Retry GET /api/v1/stellar-pulse ─────► Atomic txHash lock + replay check
   Headers: X-Payment-TxHash: <hash>      Query Horizon tx & operations ───────► Verify successful=true,
            X-Payment-Challenge-Id: <id>  ◄───────────────────────────────────── memo match, recipient,
                                          Mark txHash & challenge redeemed       native amount >= price
6. ◄───────────────────────────────────── HTTP 200 OK + X-Payment-Receipt
   Unlocked JSON resource + proof         (Stellar Expert link & ledger proof)
```

---

## Metered API Endpoints Included

| Method & Endpoint | Price (XLM) | Utility |
| :--- | :---: | :--- |
| `POST /api/v1/audit-site` | `0.25 XLM` | Live HTTP header + HTML security/SEO/a11y audit (with SSRF protection blocking loopback/private IPs) or inline HTML snapshot audit. |
| `GET /api/v1/stellar-pulse` | `0.15 XLM` | Real-time Stellar Testnet telemetry from Horizon (latest ledger, avg close time, tx/op throughput, fee pressure, settlement readiness). |
| `POST /api/v1/verify-quote` | `0.10 XLM` | SHA-256 digest + authentic **Ed25519 Stellar Keypair signature** over an agent SLA/price quote, verifiable offline by downstream agents. |
| `POST /api/v1/deep-research` | `5.00 XLM` | High-cost synthesis endpoint intentionally priced above default `1.00 XLM` cap to demonstrate pre-sign Policy Firewall blocking. |

Discovery document: `GET /.well-known/x402.json` · Health endpoint: `GET /health`

---

## Reusable Middleware for Stellar Developers

Drop `requireX402Payment` into any Express route in 3 lines:

```ts
import { requireX402Payment } from './src/x402/middleware.js';

app.get('/api/v1/my-tool', requireX402Payment({
  priceXlm: '0.2000000',
  description: 'Pay-per-call AI tool',
  destination: merchantPublicKey,
  horizonUrl: 'https://horizon-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  store,
  verifier,
}), handler);
```

---

## Honest Architecture Notes (What Is Real vs. Local)

- **100% Real On-Chain (Stellar Testnet):** Wallet generation (`Keypair`), Friendbot funding, native XLM payment signing & submission (`TransactionBuilder` + `Memo.text`), Horizon transaction & operation verification (`HorizonPaymentVerifier`), live network pulse telemetry, and Ed25519 quote signing all execute against real Stellar Testnet with zero mocked hashes.
- **Local State (Single-Node Hackathon Scope):**
  - The Gateway's challenge & replay-protection store (`X402ChallengeStore`) is held in-memory per process (production multi-instance deployments should swap in Redis/PostgreSQL).
  - The Agent's spend-policy firewall (`AgentSpendPolicyEngine`) enforces spend limits locally before signing and persists its audit receipt ledger to `.orbitpay-state/agent-receipts.json` (on-chain Soroban policy-escrow smart wallets are the natural Phase 2 upgrade so caps are enforced even if the agent host is compromised).
  - Unit/integration tests in `tests/orbitpay.test.ts` use an injected in-memory `PaymentVerifier` + `paymentSubmitter` so `npm test` runs deterministically offline in <2s, while `npm run verify:testnet` exercises the real live Stellar Testnet end to end.
  - `/api/v1/deep-research` returns structured synthesis data locally without calling a paid external LLM API so judges need zero third-party API keys to test the 5.00 XLM guardrail and settlement flow.

---

## Project Structure

```
sky-labs-stellar-orbit/
├── src/
│   ├── types.ts               # Core x402, policy, receipt, and trace types
│   ├── x402/
│   │   ├── protocol.ts        # BigInt stroops math, header codecs, replay-safe store
│   │   └── middleware.ts      # Reusable Express requireX402Payment() middleware
│   ├── stellar/
│   │   ├── network.ts         # Horizon client, Friendbot funding, native XLM tx builder
│   │   └── verifier.ts        # HorizonPaymentVerifier (tx + memo + op amount checks)
│   ├── agent/
│   │   ├── policy.ts          # AgentSpendPolicyEngine (per-call, 24h budget, allowlists)
│   │   └── client.ts          # OrbitPayAgentClient autonomous 402 -> pay -> 200 loop
│   ├── services/
│   │   └── endpoints.ts       # audit-site, stellar-pulse, verify-quote, deep-research
│   ├── app.ts                 # Express app factory (gateway + /demo/* control plane)
│   ├── server.ts              # 1-command server entrypoint (PORT=3402)
│   └── cli.ts                 # Standalone autonomous agent CLI
├── public/
│   ├── index.html             # Accessible, light/dark-mode Judge Dashboard
│   ├── styles.css             # Modern CSS with color-scheme & light-dark() tokens
│   └── app.js                 # Live interactive trace & replay-attack tester
├── scripts/
│   └── verify-testnet.ts      # Automated live Stellar Testnet E2E verification suite
├── tests/
│   └── orbitpay.test.ts       # Vitest unit & integration tests
├── testnet-verification-report.json
├── AGENTS.md
└── LICENSE
```

---

## License

MIT © 2026 SKY Labs (SKY Co.)
