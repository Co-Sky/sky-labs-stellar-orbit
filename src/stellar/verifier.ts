import type { Horizon } from '@stellar/stellar-sdk';
import type { PaymentVerificationResult, X402Challenge } from '../types.js';
import { stroopsToXlm, xlmToStroops } from '../x402/protocol.js';
import { createHorizonServer, DEFAULT_HORIZON_URL, getExplorerTxUrl } from './network.js';

export interface PaymentVerifier {
  verifyPayment(txHash: string, challenge: X402Challenge): Promise<PaymentVerificationResult>;
}

const TX_HASH_REGEX = /^[0-9a-f]{64}$/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Verifies real Stellar Testnet payment receipts directly against Horizon.
 * Checks:
 *  1. Valid 64-hex tx hash & confirmed on-chain transaction (`tx.successful === true`)
 *  2. Exact Text Memo match (`tx.memo === challenge.memo`) binding tx to this specific x402 invoice
 *  3. Native XLM payment operation to `challenge.destination` with amount >= `challenge.amountStroops`
 */
export class HorizonPaymentVerifier implements PaymentVerifier {
  private readonly server: Horizon.Server;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;

  constructor(options?: { horizonUrl?: string; maxAttempts?: number; retryDelayMs?: number }) {
    this.server = createHorizonServer(options?.horizonUrl ?? DEFAULT_HORIZON_URL);
    this.maxAttempts = options?.maxAttempts ?? 4;
    this.retryDelayMs = options?.retryDelayMs ?? 900;
  }

  async verifyPayment(txHash: string, challenge: X402Challenge): Promise<PaymentVerificationResult> {
    const cleanHash = txHash.trim().toLowerCase();
    if (!TX_HASH_REGEX.test(cleanHash)) {
      return {
        valid: false,
        reason: `Invalid Stellar transaction hash format: "${txHash}" (expected 64 hex chars)`,
      };
    }

    let txRecord: Horizon.ServerApi.TransactionRecord | undefined;
    let lastError: string | undefined;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        txRecord = await this.server.transactions().transaction(cleanHash).call();
        break;
      } catch (err: unknown) {
        const status =
          (err as { response?: { status?: number } })?.response?.status ??
          (err as { status?: number })?.status;
        lastError = err instanceof Error ? err.message : String(err);
        if (status === 404 && attempt < this.maxAttempts) {
          await sleep(this.retryDelayMs);
          continue;
        }
        return {
          valid: false,
          reason:
            status === 404
              ? `Transaction ${cleanHash} not found on Stellar Testnet Horizon`
              : `Horizon lookup failed for ${cleanHash}: ${lastError}`,
        };
      }
    }

    if (!txRecord) {
      return {
        valid: false,
        reason: `Transaction ${cleanHash} could not be retrieved from Horizon: ${lastError ?? 'unknown error'}`,
      };
    }

    if (!txRecord.successful) {
      return {
        valid: false,
        reason: `Transaction ${cleanHash} failed on-chain (successful=false)`,
      };
    }

    if (txRecord.memo_type !== 'text' || txRecord.memo !== challenge.memo) {
      return {
        valid: false,
        reason: `Memo mismatch: expected text memo "${challenge.memo}", found ${txRecord.memo_type}:"${txRecord.memo ?? ''}"`,
      };
    }

    const opsPage = await this.server.operations().forTransaction(cleanHash).limit(20).call();
    const requiredStroops = BigInt(challenge.amountStroops);

    let paidStroops = 0n;
    for (const op of opsPage.records) {
      if (op.type === 'payment') {
        const payOp = op as Horizon.ServerApi.PaymentOperationRecord;
        if (payOp.asset_type === 'native' && payOp.to === challenge.destination) {
          paidStroops += xlmToStroops(payOp.amount);
        }
      } else if (op.type === 'create_account') {
        const createOp = op as Horizon.ServerApi.CreateAccountOperationRecord;
        if (createOp.account === challenge.destination) {
          paidStroops += xlmToStroops(createOp.starting_balance);
        }
      }
    }

    if (paidStroops < requiredStroops) {
      return {
        valid: false,
        reason: `Insufficient payment to ${challenge.destination}: required ${challenge.amountXlm} XLM, verified ${stroopsToXlm(paidStroops)} XLM`,
      };
    }

    return {
      valid: true,
      proof: {
        txHash: cleanHash,
        ledger: txRecord.ledger_attr,
        sourceAccount: txRecord.source_account,
        destinationAccount: challenge.destination,
        amountXlm: stroopsToXlm(paidStroops),
        amountStroops: paidStroops.toString(),
        memo: challenge.memo,
        createdAt: txRecord.created_at,
        explorerUrl: getExplorerTxUrl(cleanHash),
      },
    };
  }
}
