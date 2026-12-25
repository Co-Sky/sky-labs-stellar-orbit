/**
 * OrbitPay x402 — Core Protocol, Policy & Stellar Verification Types
 */

export const STROOPS_PER_XLM = 10_000_000n;

export const X402_HEADERS = {
  WWW_AUTHENTICATE: 'www-authenticate',
  PAYMENT_REQUIRED: 'x-payment-required',
  PAYMENT_TX_HASH: 'x-payment-txhash',
  PAYMENT_CHALLENGE_ID: 'x-payment-challenge-id',
  PAYMENT_RECEIPT: 'x-payment-receipt',
  PAYMENT_SCHEME: 'x-payment-scheme',
} as const;

export const X402_SCHEME = 'stellar-xlm-exact';
export const STELLAR_TESTNET_NETWORK_ID = 'stellar:testnet';

export interface X402Challenge {
  version: 'x402/1.0';
  scheme: typeof X402_SCHEME;
  network: typeof STELLAR_TESTNET_NETWORK_ID;
  networkPassphrase: string;
  horizonUrl: string;
  challengeId: string;
  endpoint: string;
  method: string;
  destination: string;
  asset: 'XLM';
  amountXlm: string;
  amountStroops: string;
  /** 28-byte ASCII text memo binding the on-chain Stellar tx to this exact invoice */
  memo: string;
  description: string;
  issuedAt: string;
  expiresAt: string;
}

export interface X402ChallengeResponse {
  error: 'payment_required';
  message: string;
  protocol: 'x402';
  challenge: X402Challenge;
  instructions: {
    step1: string;
    step2: string;
    retryHeaders: {
      'X-Payment-TxHash': string;
      'X-Payment-Challenge-Id': string;
    };
  };
}

export interface VerifiedPaymentProof {
  txHash: string;
  ledger: number;
  sourceAccount: string;
  destinationAccount: string;
  amountXlm: string;
  amountStroops: string;
  memo: string;
  createdAt: string;
  explorerUrl: string;
}

export interface PaymentVerificationResult {
  valid: boolean;
  reason?: string;
  proof?: VerifiedPaymentProof;
}

export interface X402Receipt {
  challengeId: string;
  endpoint: string;
  method: string;
  settledAt: string;
  proof: VerifiedPaymentProof;
}

export interface SpendPolicy {
  /** Maximum XLM allowed per single autonomous API call */
  maxPerCallXlm: string;
  /** Maximum cumulative XLM allowed in a rolling 24-hour window */
  dailyBudgetXlm: string;
  /** Allowed path prefixes (e.g. ["/api/v1/audit-site", "/api/v1/stellar-pulse"]) or ["*"] */
  allowedEndpoints: string[];
  /** Optional merchant Stellar public key allowlist (empty = allow any valid G... account) */
  allowedRecipients: string[];
  /** Reject challenges whose expiry timestamp is already passed */
  enforceExpiry: boolean;
}

export interface PolicyEvaluation {
  approved: boolean;
  reason: string;
  ruleTriggered?:
    | 'INVALID_AMOUNT'
    | 'CHALLENGE_EXPIRED'
    | 'ENDPOINT_NOT_ALLOWED'
    | 'RECIPIENT_NOT_ALLOWED'
    | 'EXCEEDS_PER_CALL_CAP'
    | 'EXCEEDS_DAILY_BUDGET';
  requestedXlm: string;
  spentLast24hXlm: string;
  remainingDailyBudgetXlm: string;
}

export interface AgentReceiptRecord {
  id: string;
  timestamp: string;
  endpoint: string;
  method: string;
  status: 'PAID_AND_UNLOCKED' | 'BLOCKED_BY_POLICY' | 'PAYMENT_FAILED' | 'GATEWAY_REJECTED';
  challengeId: string;
  amountXlm: string;
  amountStroops: string;
  destination: string;
  memo: string;
  policyEvaluation: PolicyEvaluation;
  txHash?: string;
  ledger?: number;
  explorerUrl?: string;
  httpStatus?: number;
  latencyMs: number;
  error?: string;
}

export interface TraceStep {
  step: number;
  phase:
    | 'REQUEST'
    | 'CHALLENGE_402'
    | 'POLICY_CHECK'
    | 'STELLAR_TX_SUBMIT'
    | 'HORIZON_VERIFY'
    | 'UNLOCKED_200'
    | 'BLOCKED'
    | 'ERROR';
  title: string;
  detail: string;
  timestamp: string;
  data?: Record<string, unknown>;
}

export interface AutonomousCallResult<T = unknown> {
  ok: boolean;
  httpStatus: number;
  blockedByPolicy: boolean;
  challenge?: X402Challenge;
  policyEvaluation?: PolicyEvaluation;
  receipt?: X402Receipt;
  payload?: T;
  error?: string;
  trace: TraceStep[];
  latencyMs: number;
}

export interface EndpointCatalogItem {
  path: string;
  method: 'GET' | 'POST';
  priceXlm: string;
  description: string;
  sampleBody?: Record<string, unknown>;
  category: 'security' | 'telemetry' | 'attestation' | 'guardrail-test';
}
