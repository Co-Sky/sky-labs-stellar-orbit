import type { NextFunction, Request, Response } from 'express';
import {
  X402_HEADERS,
  X402_SCHEME,
  type X402Receipt,
} from '../types.js';
import type { PaymentVerifier } from '../stellar/verifier.js';
import {
  buildChallengeResponseBody,
  encodePaymentRequiredHeader,
  encodeReceiptHeader,
  formatWwwAuthenticate,
  type X402ChallengeStore,
} from './protocol.js';

export interface X402MiddlewareOptions {
  priceXlm: string;
  description: string;
  destination: string;
  horizonUrl: string;
  networkPassphrase: string;
  store: X402ChallengeStore;
  verifier: PaymentVerifier;
}

function sendChallenge(res: Response, options: X402MiddlewareOptions, req: Request, extra?: Record<string, unknown>): void {
  const endpoint = `${req.baseUrl}${req.path}`;
  const challenge = options.store.issueChallenge({
    endpoint,
    method: req.method,
    destination: options.destination,
    amountXlm: options.priceXlm,
    description: options.description,
    horizonUrl: options.horizonUrl,
    networkPassphrase: options.networkPassphrase,
  });

  res.setHeader(X402_HEADERS.WWW_AUTHENTICATE, formatWwwAuthenticate(challenge));
  res.setHeader(X402_HEADERS.PAYMENT_REQUIRED, encodePaymentRequiredHeader(challenge));
  res.setHeader(X402_HEADERS.PAYMENT_SCHEME, X402_SCHEME);
  res.setHeader('Cache-Control', 'no-store');

  res.status(402).json({
    ...buildChallengeResponseBody(challenge),
    ...(extra ?? {}),
  });
}

/**
 * Reusable Express middleware implementing HTTP 402 (x402) metered micro-payments on Stellar.
 *
 * Drop-in usage:
 *   app.post('/api/v1/audit-site', requireX402Payment({ priceXlm: '0.25', ... }), handler);
 */
export function requireX402Payment(options: X402MiddlewareOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const txHashHeader = req.header(X402_HEADERS.PAYMENT_TX_HASH)?.trim();
    const challengeIdHeader = req.header(X402_HEADERS.PAYMENT_CHALLENGE_ID)?.trim();

    if (!txHashHeader || !challengeIdHeader) {
      sendChallenge(res, options, req);
      return;
    }

    // 1. Replay protection check before doing any external Horizon calls
    const existingTx = options.store.getTxRedemption(txHashHeader);
    if (existingTx) {
      res.status(409).json({
        error: 'replay_detected',
        message: `Transaction ${txHashHeader} was already redeemed for challenge ${existingTx.challengeId} (${existingTx.endpoint}) at ${existingTx.redeemedAt}`,
        txHash: txHashHeader,
        previousChallengeId: existingTx.challengeId,
      });
      return;
    }

    const stored = options.store.getChallenge(challengeIdHeader);
    if (!stored) {
      sendChallenge(res, options, req, {
        verificationError: `Unknown challenge ID "${challengeIdHeader}". Issued a fresh x402 challenge.`,
      });
      return;
    }

    if (stored.redeemedByTxHash) {
      res.status(409).json({
        error: 'replay_detected',
        message: `Challenge ${challengeIdHeader} was already redeemed by transaction ${stored.redeemedByTxHash}`,
        challengeId: challengeIdHeader,
        redeemedByTxHash: stored.redeemedByTxHash,
      });
      return;
    }

    const requestEndpoint = `${req.baseUrl}${req.path}`;
    if (
      stored.challenge.endpoint !== requestEndpoint ||
      stored.challenge.method !== req.method.toUpperCase()
    ) {
      res.status(402).json({
        error: 'challenge_endpoint_mismatch',
        message: `Challenge ${challengeIdHeader} is bound to ${stored.challenge.method} ${stored.challenge.endpoint}, not ${req.method.toUpperCase()} ${requestEndpoint}`,
        challenge: stored.challenge,
      });
      return;
    }

    if (Date.parse(stored.challenge.expiresAt) <= Date.now()) {
      sendChallenge(res, options, req, {
        verificationError: `Challenge ${challengeIdHeader} expired at ${stored.challenge.expiresAt}. Issued a fresh x402 challenge.`,
      });
      return;
    }

    // 2. Acquire atomic in-flight lock for this txHash
    if (!options.store.acquireTxLock(txHashHeader)) {
      res.status(409).json({
        error: 'tx_verification_in_progress',
        message: `Transaction ${txHashHeader} is currently being verified by another request`,
      });
      return;
    }

    try {
      // 3. Verify payment on Stellar Testnet via Horizon
      const verification = await options.verifier.verifyPayment(txHashHeader, stored.challenge);
      if (!verification.valid || !verification.proof) {
        options.store.releaseTxLock(txHashHeader);
        res.status(402).json({
          error: 'payment_verification_failed',
          message: verification.reason ?? 'On-chain Stellar payment verification failed',
          challenge: stored.challenge,
        });
        return;
      }

      // 4. Mark challenge + txHash atomically redeemed & emit cryptographic receipt header
      options.store.markRedeemed(challengeIdHeader, txHashHeader);
      const receipt: X402Receipt = {
        challengeId: challengeIdHeader,
        endpoint: stored.challenge.endpoint,
        method: stored.challenge.method,
        settledAt: new Date().toISOString(),
        proof: verification.proof,
      };

      res.locals.x402Receipt = receipt;
      res.setHeader(X402_HEADERS.PAYMENT_RECEIPT, encodeReceiptHeader(receipt));
      res.setHeader('Cache-Control', 'no-store');
      next();
    } catch (err: unknown) {
      options.store.releaseTxLock(txHashHeader);
      res.status(502).json({
        error: 'horizon_verification_error',
        message: err instanceof Error ? err.message : 'Unexpected error verifying Stellar transaction',
      });
    }
  };
}
