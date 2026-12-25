import crypto from 'node:crypto';
import {
  STROOPS_PER_XLM,
  STELLAR_TESTNET_NETWORK_ID,
  X402_SCHEME,
  type X402Challenge,
  type X402ChallengeResponse,
  type X402Receipt,
} from '../types.js';

/**
 * Convert an XLM decimal string (up to 7 decimal places) into exact BigInt stroops.
 * Avoids IEEE-754 floating-point drift on monetary amounts.
 */
export function xlmToStroops(xlm: string | number): bigint {
  const raw = typeof xlm === 'number' ? xlm.toFixed(7) : xlm.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(raw)) {
    throw new Error(`Invalid XLM amount "${xlm}": expected non-negative decimal with up to 7 decimals`);
  }
  const [wholePart = '0', fracPart = ''] = raw.split('.');
  const paddedFrac = fracPart.padEnd(7, '0');
  return BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac);
}

/**
 * Convert BigInt stroops into a canonical 7-decimal Stellar XLM amount string.
 */
export function stroopsToXlm(stroops: bigint): string {
  if (stroops < 0n) {
    throw new Error(`Stroops cannot be negative: ${stroops.toString()}`);
  }
  const whole = stroops / STROOPS_PER_XLM;
  const frac = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${whole.toString()}.${frac}`;
}

/**
 * Format an x402 HTTP WWW-Authenticate header value following RFC 9110 auth-param style.
 */
export function formatWwwAuthenticate(challenge: X402Challenge): string {
  const params: Array<[string, string]> = [
    ['scheme', challenge.scheme],
    ['network', challenge.network],
    ['destination', challenge.destination],
    ['amount', challenge.amountXlm],
    ['asset', challenge.asset],
    ['memo', challenge.memo],
    ['challenge_id', challenge.challengeId],
    ['expires_at', challenge.expiresAt],
  ];
  return `x402 ${params.map(([k, v]) => `${k}="${v}"`).join(', ')}`;
}

/**
 * Encode challenge JSON into compact base64url for the X-Payment-Required header.
 */
export function encodePaymentRequiredHeader(challenge: X402Challenge): string {
  return Buffer.from(JSON.stringify(challenge), 'utf8').toString('base64url');
}

/**
 * Decode an X-Payment-Required base64url header back into an X402Challenge.
 */
export function decodePaymentRequiredHeader(headerValue: string): X402Challenge {
  const decoded = Buffer.from(headerValue.trim(), 'base64url').toString('utf8');
  const parsed = JSON.parse(decoded) as X402Challenge;
  if (
    parsed.version !== 'x402/1.0' ||
    parsed.scheme !== X402_SCHEME ||
    !parsed.destination ||
    !parsed.challengeId ||
    !parsed.memo ||
    !parsed.amountXlm
  ) {
    throw new Error('Malformed X-Payment-Required challenge payload');
  }
  return parsed;
}

export function encodeReceiptHeader(receipt: X402Receipt): string {
  return Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64url');
}

export function decodeReceiptHeader(headerValue: string): X402Receipt {
  return JSON.parse(Buffer.from(headerValue.trim(), 'base64url').toString('utf8')) as X402Receipt;
}

/**
 * Build a deterministic, <=28 byte ASCII Stellar Text Memo from a challenge ID.
 * Stellar Memo.text() allows a maximum of 28 UTF-8 bytes.
 */
export function buildInvoiceMemo(challengeId: string): string {
  const compact = challengeId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
  const memo = `x402:${compact}`;
  if (Buffer.byteLength(memo, 'utf8') > 28) {
    throw new Error(`Invoice memo exceeds 28 bytes: ${memo}`);
  }
  return memo;
}

export interface StoredChallenge {
  challenge: X402Challenge;
  redeemedByTxHash?: string;
  redeemedAt?: string;
}

/**
 * In-memory replay-safe challenge & transaction redemption ledger for the x402 Gateway.
 * Guarantees every Stellar transaction hash and every challenge invoice can unlock at most ONE call.
 */
export class X402ChallengeStore {
  private readonly challenges = new Map<string, StoredChallenge>();
  private readonly redeemedTxHashes = new Map<string, { challengeId: string; endpoint: string; redeemedAt: string }>();
  private readonly inFlightTxHashes = new Set<string>();
  private readonly ttlMs: number;

  constructor(ttlMs = 5 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }

  issueChallenge(params: {
    endpoint: string;
    method: string;
    destination: string;
    amountXlm: string;
    description: string;
    horizonUrl: string;
    networkPassphrase: string;
  }): X402Challenge {
    const amountStroops = xlmToStroops(params.amountXlm);
    const normalizedXlm = stroopsToXlm(amountStroops);
    const challengeId = `orb_${crypto.randomBytes(8).toString('hex')}`;
    const memo = buildInvoiceMemo(challengeId);
    const now = Date.now();

    const challenge: X402Challenge = {
      version: 'x402/1.0',
      scheme: X402_SCHEME,
      network: STELLAR_TESTNET_NETWORK_ID,
      networkPassphrase: params.networkPassphrase,
      horizonUrl: params.horizonUrl,
      challengeId,
      endpoint: params.endpoint,
      method: params.method.toUpperCase(),
      destination: params.destination,
      asset: 'XLM',
      amountXlm: normalizedXlm,
      amountStroops: amountStroops.toString(),
      memo,
      description: params.description,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
    };

    this.challenges.set(challengeId, { challenge });
    this.pruneExpired();
    return challenge;
  }

  getChallenge(challengeId: string): StoredChallenge | undefined {
    return this.challenges.get(challengeId);
  }

  isTxRedeemed(txHash: string): boolean {
    return this.redeemedTxHashes.has(txHash.toLowerCase());
  }

  getTxRedemption(txHash: string): { challengeId: string; endpoint: string; redeemedAt: string } | undefined {
    return this.redeemedTxHashes.get(txHash.toLowerCase());
  }

  /** Acquire an atomic in-flight lock so concurrent requests cannot race the same txHash */
  acquireTxLock(txHash: string): boolean {
    const normalized = txHash.toLowerCase();
    if (this.redeemedTxHashes.has(normalized) || this.inFlightTxHashes.has(normalized)) {
      return false;
    }
    this.inFlightTxHashes.add(normalized);
    return true;
  }

  releaseTxLock(txHash: string): void {
    this.inFlightTxHashes.delete(txHash.toLowerCase());
  }

  markRedeemed(challengeId: string, txHash: string): void {
    const normalized = txHash.toLowerCase();
    const record = this.challenges.get(challengeId);
    const redeemedAt = new Date().toISOString();
    if (record) {
      record.redeemedByTxHash = normalized;
      record.redeemedAt = redeemedAt;
    }
    this.redeemedTxHashes.set(normalized, {
      challengeId,
      endpoint: record?.challenge.endpoint ?? 'unknown',
      redeemedAt,
    });
    this.inFlightTxHashes.delete(normalized);
  }

  getStats(): { activeChallenges: number; redeemedTransactions: number } {
    this.pruneExpired();
    return {
      activeChallenges: this.challenges.size,
      redeemedTransactions: this.redeemedTxHashes.size,
    };
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [id, entry] of this.challenges.entries()) {
      const expiresAtMs = Date.parse(entry.challenge.expiresAt);
      if (!entry.redeemedByTxHash && expiresAtMs < cutoff) {
        this.challenges.delete(id);
      }
    }
  }
}

export function buildChallengeResponseBody(challenge: X402Challenge): X402ChallengeResponse {
  return {
    error: 'payment_required',
    message: `Payment of ${challenge.amountXlm} XLM on Stellar Testnet required to access ${challenge.method} ${challenge.endpoint}`,
    protocol: 'x402',
    challenge,
    instructions: {
      step1: `Submit a Stellar Testnet native XLM payment of ${challenge.amountXlm} XLM to ${challenge.destination} with Text Memo "${challenge.memo}".`,
      step2: `Retry ${challenge.method} ${challenge.endpoint} with the confirmed transaction hash in X-Payment-TxHash and "${challenge.challengeId}" in X-Payment-Challenge-Id.`,
      retryHeaders: {
        'X-Payment-TxHash': '<64-char-stellar-tx-hash>',
        'X-Payment-Challenge-Id': challenge.challengeId,
      },
    },
  };
}
