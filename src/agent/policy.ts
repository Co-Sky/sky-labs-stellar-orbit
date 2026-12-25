import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentReceiptRecord,
  PolicyEvaluation,
  SpendPolicy,
  X402Challenge,
} from '../types.js';
import { stroopsToXlm, xlmToStroops } from '../x402/protocol.js';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_SPEND_POLICY: SpendPolicy = {
  maxPerCallXlm: '1.0000000',
  dailyBudgetXlm: '5.0000000',
  allowedEndpoints: ['/api/v1/audit-site', '/api/v1/stellar-pulse', '/api/v1/verify-quote'],
  allowedRecipients: [],
  enforceExpiry: true,
};

/**
 * Autonomous Agent Spend-Policy Firewall.
 * Evaluates every x402 invoice BEFORE the agent signs a Stellar transaction.
 * Uses exact BigInt stroop math and persists an auditable receipt ledger.
 */
export class AgentSpendPolicyEngine {
  private policy: SpendPolicy;
  private receipts: AgentReceiptRecord[] = [];
  private readonly ledgerPath?: string;

  constructor(initialPolicy?: Partial<SpendPolicy>, ledgerPath?: string) {
    this.policy = {
      ...DEFAULT_SPEND_POLICY,
      ...initialPolicy,
      maxPerCallXlm: stroopsToXlm(xlmToStroops(initialPolicy?.maxPerCallXlm ?? DEFAULT_SPEND_POLICY.maxPerCallXlm)),
      dailyBudgetXlm: stroopsToXlm(xlmToStroops(initialPolicy?.dailyBudgetXlm ?? DEFAULT_SPEND_POLICY.dailyBudgetXlm)),
    };
    this.ledgerPath = ledgerPath;
    if (this.ledgerPath) {
      this.loadLedgerFromDisk();
    }
  }

  getPolicy(): SpendPolicy {
    return {
      ...this.policy,
      allowedEndpoints: [...this.policy.allowedEndpoints],
      allowedRecipients: [...this.policy.allowedRecipients],
    };
  }

  updatePolicy(next: Partial<SpendPolicy>): SpendPolicy {
    const merged: SpendPolicy = {
      ...this.policy,
      ...next,
    };
    // Validate XLM amounts strictly before applying
    merged.maxPerCallXlm = stroopsToXlm(xlmToStroops(merged.maxPerCallXlm));
    merged.dailyBudgetXlm = stroopsToXlm(xlmToStroops(merged.dailyBudgetXlm));
    merged.allowedEndpoints = merged.allowedEndpoints.map((e) => e.trim()).filter(Boolean);
    merged.allowedRecipients = merged.allowedRecipients.map((r) => r.trim()).filter(Boolean);
    this.policy = merged;
    return this.getPolicy();
  }

  getSpentLast24hStroops(nowMs = Date.now()): bigint {
    const cutoff = nowMs - TWENTY_FOUR_HOURS_MS;
    let total = 0n;
    for (const r of this.receipts) {
      if (r.status === 'PAID_AND_UNLOCKED' || r.status === 'GATEWAY_REJECTED') {
        const ts = Date.parse(r.timestamp);
        if (!Number.isNaN(ts) && ts >= cutoff && r.txHash) {
          total += BigInt(r.amountStroops);
        }
      }
    }
    return total;
  }

  getBudgetSummary(nowMs = Date.now()): {
    maxPerCallXlm: string;
    dailyBudgetXlm: string;
    spentLast24hXlm: string;
    remainingDailyBudgetXlm: string;
    utilizationPct: number;
    totalTransactions: number;
    blockedCalls: number;
  } {
    const dailyCap = xlmToStroops(this.policy.dailyBudgetXlm);
    const spent = this.getSpentLast24hStroops(nowMs);
    const remaining = dailyCap > spent ? dailyCap - spent : 0n;
    const utilizationPct =
      dailyCap === 0n ? 100 : Math.min(100, Number((spent * 10_000n) / dailyCap) / 100);

    return {
      maxPerCallXlm: this.policy.maxPerCallXlm,
      dailyBudgetXlm: this.policy.dailyBudgetXlm,
      spentLast24hXlm: stroopsToXlm(spent),
      remainingDailyBudgetXlm: stroopsToXlm(remaining),
      utilizationPct,
      totalTransactions: this.receipts.filter((r) => r.status === 'PAID_AND_UNLOCKED').length,
      blockedCalls: this.receipts.filter((r) => r.status === 'BLOCKED_BY_POLICY').length,
    };
  }

  evaluate(challenge: X402Challenge, nowMs = Date.now()): PolicyEvaluation {
    const spentStroops = this.getSpentLast24hStroops(nowMs);
    const dailyCapStroops = xlmToStroops(this.policy.dailyBudgetXlm);
    const perCallCapStroops = xlmToStroops(this.policy.maxPerCallXlm);
    const remainingStroops = dailyCapStroops > spentStroops ? dailyCapStroops - spentStroops : 0n;

    let requestedStroops: bigint;
    try {
      requestedStroops = xlmToStroops(challenge.amountXlm);
      if (requestedStroops <= 0n) {
        return {
          approved: false,
          ruleTriggered: 'INVALID_AMOUNT',
          reason: `Requested payment amount must be > 0 XLM (got ${challenge.amountXlm})`,
          requestedXlm: challenge.amountXlm,
          spentLast24hXlm: stroopsToXlm(spentStroops),
          remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
        };
      }
    } catch {
      return {
        approved: false,
        ruleTriggered: 'INVALID_AMOUNT',
        reason: `Malformed XLM amount in x402 challenge: "${challenge.amountXlm}"`,
        requestedXlm: challenge.amountXlm,
        spentLast24hXlm: stroopsToXlm(spentStroops),
        remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
      };
    }

    const requestedXlm = stroopsToXlm(requestedStroops);

    if (this.policy.enforceExpiry) {
      const expiresMs = Date.parse(challenge.expiresAt);
      if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
        return {
          approved: false,
          ruleTriggered: 'CHALLENGE_EXPIRED',
          reason: `x402 challenge ${challenge.challengeId} expired at ${challenge.expiresAt}`,
          requestedXlm,
          spentLast24hXlm: stroopsToXlm(spentStroops),
          remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
        };
      }
    }

    if (!this.isEndpointAllowed(challenge.endpoint)) {
      return {
        approved: false,
        ruleTriggered: 'ENDPOINT_NOT_ALLOWED',
        reason: `Endpoint "${challenge.endpoint}" is not in allowedEndpoints [${this.policy.allowedEndpoints.join(', ')}]`,
        requestedXlm,
        spentLast24hXlm: stroopsToXlm(spentStroops),
        remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
      };
    }

    if (
      this.policy.allowedRecipients.length > 0 &&
      !this.policy.allowedRecipients.includes(challenge.destination)
    ) {
      return {
        approved: false,
        ruleTriggered: 'RECIPIENT_NOT_ALLOWED',
        reason: `Recipient ${challenge.destination} is not in allowedRecipients allowlist`,
        requestedXlm,
        spentLast24hXlm: stroopsToXlm(spentStroops),
        remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
      };
    }

    if (requestedStroops > perCallCapStroops) {
      return {
        approved: false,
        ruleTriggered: 'EXCEEDS_PER_CALL_CAP',
        reason: `Requested ${requestedXlm} XLM exceeds per-call spend cap of ${this.policy.maxPerCallXlm} XLM`,
        requestedXlm,
        spentLast24hXlm: stroopsToXlm(spentStroops),
        remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
      };
    }

    if (spentStroops + requestedStroops > dailyCapStroops) {
      return {
        approved: false,
        ruleTriggered: 'EXCEEDS_DAILY_BUDGET',
        reason: `Requested ${requestedXlm} XLM would exceed 24h budget (${stroopsToXlm(spentStroops)} / ${this.policy.dailyBudgetXlm} XLM already spent)`,
        requestedXlm,
        spentLast24hXlm: stroopsToXlm(spentStroops),
        remainingDailyBudgetXlm: stroopsToXlm(remainingStroops),
      };
    }

    return {
      approved: true,
      reason: `Approved: ${requestedXlm} XLM is within per-call cap (${this.policy.maxPerCallXlm} XLM) and 24h budget (${stroopsToXlm(remainingStroops)} XLM remaining)`,
      requestedXlm,
      spentLast24hXlm: stroopsToXlm(spentStroops),
      remainingDailyBudgetXlm: stroopsToXlm(remainingStroops - requestedStroops),
    };
  }

  recordReceipt(record: AgentReceiptRecord): void {
    this.receipts.unshift(record);
    if (this.receipts.length > 200) {
      this.receipts.length = 200;
    }
    this.saveLedgerToDisk();
  }

  getReceipts(limit = 50): AgentReceiptRecord[] {
    return this.receipts.slice(0, limit);
  }

  clearReceipts(): void {
    this.receipts = [];
    this.saveLedgerToDisk();
  }

  private isEndpointAllowed(endpoint: string): boolean {
    if (this.policy.allowedEndpoints.includes('*')) {
      return true;
    }
    const cleanPath = endpoint.split('?')[0] ?? endpoint;
    return this.policy.allowedEndpoints.some((pattern) => {
      if (pattern.endsWith('*')) {
        return cleanPath.startsWith(pattern.slice(0, -1));
      }
      return cleanPath === pattern;
    });
  }

  private loadLedgerFromDisk(): void {
    if (!this.ledgerPath) return;
    try {
      if (fs.existsSync(this.ledgerPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8')) as AgentReceiptRecord[];
        if (Array.isArray(parsed)) {
          this.receipts = parsed;
        }
      }
    } catch {
      this.receipts = [];
    }
  }

  private saveLedgerToDisk(): void {
    if (!this.ledgerPath) return;
    try {
      fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
      fs.writeFileSync(this.ledgerPath, JSON.stringify(this.receipts, null, 2), 'utf8');
    } catch {
      // Non-fatal persistence error in read-only environments
    }
  }
}
