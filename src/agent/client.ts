import crypto from 'node:crypto';
import type { Keypair } from '@stellar/stellar-sdk';
import {
  X402_HEADERS,
  type AgentReceiptRecord,
  type AutonomousCallResult,
  type TraceStep,
  type X402Challenge,
  type X402ChallengeResponse,
  type X402Receipt,
} from '../types.js';
import {
  decodePaymentRequiredHeader,
  decodeReceiptHeader,
} from '../x402/protocol.js';
import {
  DEFAULT_HORIZON_URL,
  DEFAULT_NETWORK_PASSPHRASE,
  submitNativePayment,
  type StellarPaymentSubmission,
} from '../stellar/network.js';
import type { AgentSpendPolicyEngine } from './policy.js';

export type PaymentSubmitter = (params: {
  senderKeypair: Keypair;
  destination: string;
  amountXlm: string;
  memo: string;
  horizonUrl: string;
  networkPassphrase: string;
}) => Promise<StellarPaymentSubmission>;

export interface OrbitPayAgentOptions {
  keypair: Keypair;
  policyEngine: AgentSpendPolicyEngine;
  horizonUrl?: string;
  networkPassphrase?: string;
  paymentSubmitter?: PaymentSubmitter;
}

/**
 * Autonomous AI Agent Client for OrbitPay x402 on Stellar.
 *
 * Full lifecycle:
 *   1. Requests a metered API resource
 *   2. Detects HTTP 402 Payment Required & parses x402 Stellar challenge
 *   3. Evaluates challenge against local AgentSpendPolicyEngine BEFORE signing
 *   4. Submits real Stellar Testnet XLM payment with invoice Text Memo
 *   5. Retries request with X-Payment-TxHash + X-Payment-Challenge-Id
 *   6. Records verifiable receipt with Stellar Expert explorer link
 */
export class OrbitPayAgentClient {
  readonly keypair: Keypair;
  readonly policyEngine: AgentSpendPolicyEngine;
  private readonly horizonUrl: string;
  private readonly networkPassphrase: string;
  private readonly paymentSubmitter: PaymentSubmitter;

  constructor(options: OrbitPayAgentOptions) {
    this.keypair = options.keypair;
    this.policyEngine = options.policyEngine;
    this.horizonUrl = options.horizonUrl ?? DEFAULT_HORIZON_URL;
    this.networkPassphrase = options.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
    this.paymentSubmitter = options.paymentSubmitter ?? submitNativePayment;
  }

  get publicKey(): string {
    return this.keypair.publicKey();
  }

  async callMeteredEndpoint<T = unknown>(
    baseUrl: string,
    endpointPath: string,
    options?: {
      method?: 'GET' | 'POST';
      body?: Record<string, unknown>;
    },
  ): Promise<AutonomousCallResult<T>> {
    const startMs = Date.now();
    const method = options?.method ?? 'GET';
    const url = `${baseUrl.replace(/\/$/, '')}${endpointPath}`;
    const trace: TraceStep[] = [];
    let stepNum = 0;

    const addTrace = (
      phase: TraceStep['phase'],
      title: string,
      detail: string,
      data?: Record<string, unknown>,
    ): void => {
      stepNum += 1;
      trace.push({
        step: stepNum,
        phase,
        title,
        detail,
        timestamp: new Date().toISOString(),
        data,
      });
    };

    const makeRequestInit = (extraHeaders?: Record<string, string>): RequestInit => {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        ...(extraHeaders ?? {}),
      };
      return {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(options?.body ?? {}) : undefined,
      };
    };

    // Step 1: Initial unauthenticated request
    addTrace('REQUEST', `Call ${method} ${endpointPath}`, `Agent sends initial request to ${url}`);
    const initialRes = await fetch(url, makeRequestInit());

    if (initialRes.status !== 402) {
      const body = await initialRes.json().catch(() => null);
      if (initialRes.ok) {
        addTrace('UNLOCKED_200', 'Resource Unlocked (No Payment Required)', `HTTP ${initialRes.status}`);
      } else {
        addTrace('ERROR', `Unexpected HTTP ${initialRes.status}`, 'Gateway did not return an x402 challenge');
      }
      return {
        ok: initialRes.ok,
        httpStatus: initialRes.status,
        blockedByPolicy: false,
        payload: body as T,
        trace,
        latencyMs: Date.now() - startMs,
      };
    }

    // Step 2: Parse x402 challenge from header (primary) or JSON body (fallback)
    const rawHeader = initialRes.headers.get(X402_HEADERS.PAYMENT_REQUIRED);
    const bodyJson = (await initialRes.json().catch(() => null)) as X402ChallengeResponse | null;
    let challenge: X402Challenge;
    try {
      challenge = rawHeader
        ? decodePaymentRequiredHeader(rawHeader)
        : (bodyJson?.challenge as X402Challenge);
      if (!challenge || !challenge.challengeId) {
        throw new Error('Missing x402 challenge details in 402 response');
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      addTrace('ERROR', 'Failed to parse x402 challenge', message);
      return {
        ok: false,
        httpStatus: 402,
        blockedByPolicy: false,
        error: message,
        trace,
        latencyMs: Date.now() - startMs,
      };
    }

    addTrace(
      'CHALLENGE_402',
      'HTTP 402 Payment Required Received',
      `Gateway requests ${challenge.amountXlm} XLM to ${challenge.destination.slice(0, 8)}... with memo "${challenge.memo}"`,
      {
        challengeId: challenge.challengeId,
        amountXlm: challenge.amountXlm,
        destination: challenge.destination,
        memo: challenge.memo,
        expiresAt: challenge.expiresAt,
      },
    );

    // Step 3: Evaluate Agent Spend-Policy Firewall BEFORE touching the wallet
    const policyEvaluation = this.policyEngine.evaluate(challenge);
    if (!policyEvaluation.approved) {
      addTrace(
        'BLOCKED',
        `Policy Firewall Blocked (${policyEvaluation.ruleTriggered})`,
        policyEvaluation.reason,
        {
          ruleTriggered: policyEvaluation.ruleTriggered,
          requestedXlm: policyEvaluation.requestedXlm,
          spentLast24hXlm: policyEvaluation.spentLast24hXlm,
          remainingDailyBudgetXlm: policyEvaluation.remainingDailyBudgetXlm,
        },
      );

      const record: AgentReceiptRecord = {
        id: `rec_${crypto.randomBytes(6).toString('hex')}`,
        timestamp: new Date().toISOString(),
        endpoint: challenge.endpoint,
        method: challenge.method,
        status: 'BLOCKED_BY_POLICY',
        challengeId: challenge.challengeId,
        amountXlm: challenge.amountXlm,
        amountStroops: challenge.amountStroops,
        destination: challenge.destination,
        memo: challenge.memo,
        policyEvaluation,
        httpStatus: 402,
        latencyMs: Date.now() - startMs,
      };
      this.policyEngine.recordReceipt(record);

      return {
        ok: false,
        httpStatus: 402,
        blockedByPolicy: true,
        challenge,
        policyEvaluation,
        error: policyEvaluation.reason,
        trace,
        latencyMs: Date.now() - startMs,
      };
    }

    addTrace('POLICY_CHECK', 'Spend Policy Approved', policyEvaluation.reason, {
      requestedXlm: policyEvaluation.requestedXlm,
      remainingAfterCallXlm: policyEvaluation.remainingDailyBudgetXlm,
    });

    // Step 4: Sign & submit real Stellar Testnet payment
    let submission: StellarPaymentSubmission;
    try {
      submission = await this.paymentSubmitter({
        senderKeypair: this.keypair,
        destination: challenge.destination,
        amountXlm: challenge.amountXlm,
        memo: challenge.memo,
        horizonUrl: challenge.horizonUrl || this.horizonUrl,
        networkPassphrase: challenge.networkPassphrase || this.networkPassphrase,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      addTrace('ERROR', 'Stellar Payment Submission Failed', message);
      this.policyEngine.recordReceipt({
        id: `rec_${crypto.randomBytes(6).toString('hex')}`,
        timestamp: new Date().toISOString(),
        endpoint: challenge.endpoint,
        method: challenge.method,
        status: 'PAYMENT_FAILED',
        challengeId: challenge.challengeId,
        amountXlm: challenge.amountXlm,
        amountStroops: challenge.amountStroops,
        destination: challenge.destination,
        memo: challenge.memo,
        policyEvaluation,
        latencyMs: Date.now() - startMs,
        error: message,
      });
      return {
        ok: false,
        httpStatus: 500,
        blockedByPolicy: false,
        challenge,
        policyEvaluation,
        error: message,
        trace,
        latencyMs: Date.now() - startMs,
      };
    }

    addTrace(
      'STELLAR_TX_SUBMIT',
      `Stellar Testnet Tx Confirmed (Ledger #${submission.ledger})`,
      `Sent ${submission.amountXlm} XLM with memo "${submission.memo}" · tx ${submission.txHash.slice(0, 12)}...`,
      {
        txHash: submission.txHash,
        ledger: submission.ledger,
        feePaidStroops: submission.feePaidStroops,
        explorerUrl: submission.explorerUrl,
      },
    );

    // Step 5: Retry original request with on-chain tx proof headers
    addTrace(
      'HORIZON_VERIFY',
      'Submitting Proof to Gateway for Horizon Verification',
      `Retrying ${method} ${endpointPath} with X-Payment-TxHash & X-Payment-Challenge-Id`,
    );

    const retryRes = await fetch(
      url,
      makeRequestInit({
        [X402_HEADERS.PAYMENT_TX_HASH]: submission.txHash,
        [X402_HEADERS.PAYMENT_CHALLENGE_ID]: challenge.challengeId,
      }),
    );

    const retryJson = await retryRes.json().catch(() => null);
    const receiptHeader = retryRes.headers.get(X402_HEADERS.PAYMENT_RECEIPT);
    let receipt: X402Receipt | undefined;
    if (receiptHeader) {
      try {
        receipt = decodeReceiptHeader(receiptHeader);
      } catch {
        // Fallback below
      }
    }

    if (!retryRes.ok) {
      const errMsg =
        (retryJson as { message?: string } | null)?.message ??
        `Gateway rejected payment proof with HTTP ${retryRes.status}`;
      addTrace('ERROR', `Gateway Verification Failed (HTTP ${retryRes.status})`, errMsg);
      this.policyEngine.recordReceipt({
        id: `rec_${crypto.randomBytes(6).toString('hex')}`,
        timestamp: new Date().toISOString(),
        endpoint: challenge.endpoint,
        method: challenge.method,
        status: 'GATEWAY_REJECTED',
        challengeId: challenge.challengeId,
        amountXlm: challenge.amountXlm,
        amountStroops: challenge.amountStroops,
        destination: challenge.destination,
        memo: challenge.memo,
        policyEvaluation,
        txHash: submission.txHash,
        ledger: submission.ledger,
        explorerUrl: submission.explorerUrl,
        httpStatus: retryRes.status,
        latencyMs: Date.now() - startMs,
        error: errMsg,
      });

      return {
        ok: false,
        httpStatus: retryRes.status,
        blockedByPolicy: false,
        challenge,
        policyEvaluation,
        error: errMsg,
        trace,
        latencyMs: Date.now() - startMs,
      };
    }

    // Step 6: Resource unlocked! Record verifiable receipt
    addTrace(
      'UNLOCKED_200',
      'HTTP 200 OK — Paid Resource Unlocked',
      `Gateway verified tx ${submission.txHash.slice(0, 12)}... on Stellar Testnet Horizon and released payload`,
      {
        txHash: submission.txHash,
        ledger: receipt?.proof.ledger ?? submission.ledger,
        explorerUrl: submission.explorerUrl,
      },
    );

    this.policyEngine.recordReceipt({
      id: `rec_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
      endpoint: challenge.endpoint,
      method: challenge.method,
      status: 'PAID_AND_UNLOCKED',
      challengeId: challenge.challengeId,
      amountXlm: challenge.amountXlm,
      amountStroops: challenge.amountStroops,
      destination: challenge.destination,
      memo: challenge.memo,
      policyEvaluation,
      txHash: submission.txHash,
      ledger: receipt?.proof.ledger ?? submission.ledger,
      explorerUrl: submission.explorerUrl,
      httpStatus: retryRes.status,
      latencyMs: Date.now() - startMs,
    });

    return {
      ok: true,
      httpStatus: retryRes.status,
      blockedByPolicy: false,
      challenge,
      policyEvaluation,
      receipt,
      payload: retryJson as T,
      trace,
      latencyMs: Date.now() - startMs,
    };
  }

  /**
   * Attempts to replay a previously redeemed txHash + challengeId against the gateway
   * so judges and tests can verify atomic 409 Conflict replay protection.
   */
  async testReplayAttack(
    baseUrl: string,
    endpointPath: string,
    params: {
      method: 'GET' | 'POST';
      txHash: string;
      challengeId: string;
      body?: Record<string, unknown>;
    },
  ): Promise<{ httpStatus: number; rejected: boolean; body: unknown }> {
    const url = `${baseUrl.replace(/\/$/, '')}${endpointPath}`;
    const res = await fetch(url, {
      method: params.method,
      headers: {
        Accept: 'application/json',
        ...(params.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        [X402_HEADERS.PAYMENT_TX_HASH]: params.txHash,
        [X402_HEADERS.PAYMENT_CHALLENGE_ID]: params.challengeId,
      },
      body: params.method === 'POST' ? JSON.stringify(params.body ?? {}) : undefined,
    });
    const body = await res.json().catch(() => null);
    return {
      httpStatus: res.status,
      rejected: res.status === 409,
      body,
    };
  }
}
