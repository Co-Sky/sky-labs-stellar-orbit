import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_HORIZON_URL,
  DEFAULT_NETWORK_PASSPHRASE,
  fundAccountWithFriendbot,
  getExplorerAccountUrl,
  getNativeBalance,
} from '../src/stellar/network.js';
import { AgentSpendPolicyEngine } from '../src/agent/policy.js';
import { OrbitPayAgentClient } from '../src/agent/client.js';
import { createOrbitPayApp } from '../src/app.js';
import { stroopsToXlm, xlmToStroops } from '../src/x402/protocol.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPORT_PATH = path.resolve(__dirname, '../testnet-verification-report.json');

interface VerificationTxSummary {
  endpoint: string;
  method: string;
  amountXlm: string;
  challengeId: string;
  memo: string;
  txHash: string;
  ledger: number;
  explorerUrl: string;
  latencyMs: number;
}

async function main(): Promise<void> {
  console.log('\n=====================================================================');
  console.log('  OrbitPay x402 — Live Stellar Testnet End-to-End Verification Run');
  console.log('=====================================================================\n');

  const merchantKeypair = Keypair.random();
  const agentKeypair = Keypair.random();

  console.log(`1. Generated ephemeral Stellar Testnet Keypairs:`);
  console.log(`   Merchant : ${merchantKeypair.publicKey()}`);
  console.log(`   Agent    : ${agentKeypair.publicKey()}`);

  console.log('\n2. Funding Merchant & Agent wallets via Stellar Testnet Friendbot...');
  const [merchantFund, agentFund] = await Promise.all([
    fundAccountWithFriendbot(merchantKeypair.publicKey(), {
      horizonUrl: DEFAULT_HORIZON_URL,
      friendbotUrl: DEFAULT_FRIENDBOT_URL,
    }),
    fundAccountWithFriendbot(agentKeypair.publicKey(), {
      horizonUrl: DEFAULT_HORIZON_URL,
      friendbotUrl: DEFAULT_FRIENDBOT_URL,
    }),
  ]);
  assert.equal(merchantFund.funded, true, 'Merchant Friendbot funding failed');
  assert.equal(agentFund.funded, true, 'Agent Friendbot funding failed');
  console.log(`   Merchant funded: ${merchantFund.balanceXlm} XLM (tx: ${merchantFund.txHash ?? 'n/a'})`);
  console.log(`   Agent funded   : ${agentFund.balanceXlm} XLM (tx: ${agentFund.txHash ?? 'n/a'})`);

  const merchantInitialStroops = xlmToStroops(merchantFund.balanceXlm);

  const policyEngine = new AgentSpendPolicyEngine({
    maxPerCallXlm: '1.0000000',
    dailyBudgetXlm: '5.0000000',
    allowedEndpoints: ['/api/v1/verify-quote', '/api/v1/stellar-pulse', '/api/v1/audit-site'],
    allowedRecipients: [merchantKeypair.publicKey()],
    enforceExpiry: true,
  });

  const agentClient = new OrbitPayAgentClient({
    keypair: agentKeypair,
    policyEngine,
    horizonUrl: DEFAULT_HORIZON_URL,
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  });

  let baseUrl = '';
  const { app } = createOrbitPayApp({
    merchantKeypair,
    agentClient,
    horizonUrl: DEFAULT_HORIZON_URL,
    friendbotUrl: DEFAULT_FRIENDBOT_URL,
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    getSelfBaseUrl: () => baseUrl,
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n3. Ephemeral OrbitPay x402 Gateway listening on ${baseUrl}`);

  const verifiedTransactions: VerificationTxSummary[] = [];

  try {
    // -------------------------------------------------------------------------
    // TEST A: POST /api/v1/verify-quote (0.10 XLM)
    // -------------------------------------------------------------------------
    console.log('\n4. Executing real x402 call #1: POST /api/v1/verify-quote (0.10 XLM)...');
    const quoteRes = await agentClient.callMeteredEndpoint<{
      service: string;
      data: { signatureVerifiedLocally: boolean; merchantPublicKey: string; attestationId: string };
    }>(baseUrl, '/api/v1/verify-quote', {
      method: 'POST',
      body: {
        vendor: 'sky-labs-compute',
        task: 'Verify x402 autonomous quote attestation on Stellar Testnet',
        quotedPriceXlm: '0.1000000',
        slaSeconds: 10,
      },
    });
    assert.equal(quoteRes.ok, true, `verify-quote failed: ${quoteRes.error}`);
    assert.equal(quoteRes.httpStatus, 200);
    assert.ok(quoteRes.receipt?.proof.txHash, 'Missing verified txHash');
    assert.equal(quoteRes.payload?.data.signatureVerifiedLocally, true);
    verifiedTransactions.push({
      endpoint: '/api/v1/verify-quote',
      method: 'POST',
      amountXlm: quoteRes.receipt.proof.amountXlm,
      challengeId: quoteRes.receipt.challengeId,
      memo: quoteRes.receipt.proof.memo,
      txHash: quoteRes.receipt.proof.txHash,
      ledger: quoteRes.receipt.proof.ledger,
      explorerUrl: quoteRes.receipt.proof.explorerUrl,
      latencyMs: quoteRes.latencyMs,
    });
    console.log(`   PASS | Ledger #${quoteRes.receipt.proof.ledger} | ${quoteRes.receipt.proof.explorerUrl}`);

    // -------------------------------------------------------------------------
    // TEST B: GET /api/v1/stellar-pulse (0.15 XLM)
    // -------------------------------------------------------------------------
    console.log('\n5. Executing real x402 call #2: GET /api/v1/stellar-pulse (0.15 XLM)...');
    const pulseRes = await agentClient.callMeteredEndpoint<{
      service: string;
      data: { latestLedger: number; agentSettlementReadiness: string };
    }>(baseUrl, '/api/v1/stellar-pulse', { method: 'GET' });
    assert.equal(pulseRes.ok, true, `stellar-pulse failed: ${pulseRes.error}`);
    assert.equal(pulseRes.httpStatus, 200);
    assert.ok(pulseRes.receipt?.proof.txHash);
    assert.ok((pulseRes.payload?.data.latestLedger ?? 0) > 0);
    verifiedTransactions.push({
      endpoint: '/api/v1/stellar-pulse',
      method: 'GET',
      amountXlm: pulseRes.receipt.proof.amountXlm,
      challengeId: pulseRes.receipt.challengeId,
      memo: pulseRes.receipt.proof.memo,
      txHash: pulseRes.receipt.proof.txHash,
      ledger: pulseRes.receipt.proof.ledger,
      explorerUrl: pulseRes.receipt.proof.explorerUrl,
      latencyMs: pulseRes.latencyMs,
    });
    console.log(`   PASS | Ledger #${pulseRes.receipt.proof.ledger} | ${pulseRes.receipt.proof.explorerUrl}`);

    // -------------------------------------------------------------------------
    // TEST C: POST /api/v1/audit-site (0.25 XLM)
    // -------------------------------------------------------------------------
    console.log('\n6. Executing real x402 call #3: POST /api/v1/audit-site (0.25 XLM)...');
    const auditRes = await agentClient.callMeteredEndpoint<{
      service: string;
      data: { score: number; grade: string; target: string };
    }>(baseUrl, '/api/v1/audit-site', {
      method: 'POST',
      body: {
        html: '<!doctype html><html lang="en"><head><title>OrbitPay x402</title><meta name="description" content="Stellar autonomous payments"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main><h1>OrbitPay</h1></main></body></html>',
      },
    });
    assert.equal(auditRes.ok, true, `audit-site failed: ${auditRes.error}`);
    assert.equal(auditRes.httpStatus, 200);
    assert.ok(auditRes.receipt?.proof.txHash);
    assert.equal(auditRes.payload?.data.score, 100);
    verifiedTransactions.push({
      endpoint: '/api/v1/audit-site',
      method: 'POST',
      amountXlm: auditRes.receipt.proof.amountXlm,
      challengeId: auditRes.receipt.challengeId,
      memo: auditRes.receipt.proof.memo,
      txHash: auditRes.receipt.proof.txHash,
      ledger: auditRes.receipt.proof.ledger,
      explorerUrl: auditRes.receipt.proof.explorerUrl,
      latencyMs: auditRes.latencyMs,
    });
    console.log(`   PASS | Ledger #${auditRes.receipt.proof.ledger} | ${auditRes.receipt.proof.explorerUrl}`);

    // -------------------------------------------------------------------------
    // TEST D: Policy Firewall Block — Endpoint Allowlist & Per-Call Cap (0 XLM spent!)
    // -------------------------------------------------------------------------
    console.log('\n7. Testing Agent Policy Firewall on /api/v1/deep-research (5.00 XLM)...');
    const blockedEndpointRes = await agentClient.callMeteredEndpoint(
      baseUrl,
      '/api/v1/deep-research',
      { method: 'POST', body: { topic: 'Blocked by endpoint allowlist' } },
    );
    assert.equal(blockedEndpointRes.blockedByPolicy, true);
    assert.equal(blockedEndpointRes.policyEvaluation?.ruleTriggered, 'ENDPOINT_NOT_ALLOWED');
    console.log(`   PASS | Blocked by ENDPOINT_NOT_ALLOWED (0 XLM spent)`);

    policyEngine.updatePolicy({
      allowedEndpoints: [
        '/api/v1/verify-quote',
        '/api/v1/stellar-pulse',
        '/api/v1/audit-site',
        '/api/v1/deep-research',
      ],
    });
    const blockedCapRes = await agentClient.callMeteredEndpoint(
      baseUrl,
      '/api/v1/deep-research',
      { method: 'POST', body: { topic: 'Blocked by 1.00 XLM per-call cap' } },
    );
    assert.equal(blockedCapRes.blockedByPolicy, true);
    assert.equal(blockedCapRes.policyEvaluation?.ruleTriggered, 'EXCEEDS_PER_CALL_CAP');
    console.log(`   PASS | Blocked by EXCEEDS_PER_CALL_CAP (5.00 XLM > 1.00 XLM cap, 0 XLM spent)`);

    // -------------------------------------------------------------------------
    // TEST E: Atomic Replay Attack Rejection (HTTP 409 Conflict)
    // -------------------------------------------------------------------------
    console.log('\n8. Testing Replay Attack Protection (reusing confirmed txHash)...');
    const firstTx = verifiedTransactions[0]!;
    const replayRes = await agentClient.testReplayAttack(baseUrl, firstTx.endpoint, {
      method: 'POST',
      txHash: firstTx.txHash,
      challengeId: firstTx.challengeId,
    });
    assert.equal(replayRes.httpStatus, 409);
    assert.equal(replayRes.rejected, true);
    console.log(`   PASS | Replay rejected with HTTP 409 Conflict`);

    // -------------------------------------------------------------------------
    // TEST F: On-chain Merchant Balance Accounting Check (+0.5000000 XLM)
    // -------------------------------------------------------------------------
    console.log('\n9. Verifying final on-chain Stellar Testnet balances...');
    const [merchantFinal, agentFinal] = await Promise.all([
      getNativeBalance(merchantKeypair.publicKey(), DEFAULT_HORIZON_URL),
      getNativeBalance(agentKeypair.publicKey(), DEFAULT_HORIZON_URL),
    ]);
    const merchantDeltaStroops = xlmToStroops(merchantFinal.balanceXlm) - merchantInitialStroops;
    assert.equal(
      stroopsToXlm(merchantDeltaStroops),
      '0.5000000',
      `Expected merchant net delta +0.5000000 XLM, got ${stroopsToXlm(merchantDeltaStroops)}`,
    );
    console.log(`   PASS | Merchant balance delta = +${stroopsToXlm(merchantDeltaStroops)} XLM (${merchantFinal.balanceXlm} XLM)`);
    console.log(`   PASS | Agent remaining balance = ${agentFinal.balanceXlm} XLM`);

    const report = {
      verifiedAt: new Date().toISOString(),
      network: 'stellar:testnet',
      horizonUrl: DEFAULT_HORIZON_URL,
      wallets: {
        merchant: {
          publicKey: merchantKeypair.publicKey(),
          explorerUrl: getExplorerAccountUrl(merchantKeypair.publicKey()),
          friendbotTxHash: merchantFund.txHash ?? null,
          finalBalanceXlm: merchantFinal.balanceXlm,
          netReceivedXlm: stroopsToXlm(merchantDeltaStroops),
        },
        agent: {
          publicKey: agentKeypair.publicKey(),
          explorerUrl: getExplorerAccountUrl(agentKeypair.publicKey()),
          friendbotTxHash: agentFund.txHash ?? null,
          finalBalanceXlm: agentFinal.balanceXlm,
        },
      },
      verifiedPayments: verifiedTransactions,
      securityChecks: {
        endpointAllowlistBlocked: true,
        perCallCapBlocked: true,
        replayAttackRejectedWith409: true,
        onChainBalanceDeltaVerified: true,
      },
    };

    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    console.log(`\nSaved verifiable Testnet report to ${REPORT_PATH}`);
    console.log('\nALL LIVE STELLAR TESTNET CHECKS PASSED!\n');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err: unknown) => {
  console.error('\nTESTNET VERIFICATION FAILED:', err);
  process.exit(1);
});
