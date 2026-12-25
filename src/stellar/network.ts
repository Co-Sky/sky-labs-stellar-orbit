import fs from 'node:fs';
import path from 'node:path';
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { stroopsToXlm, xlmToStroops } from '../x402/protocol.js';

export const DEFAULT_HORIZON_URL =
  process.env.STELLAR_HORIZON_URL?.trim() || 'https://horizon-testnet.stellar.org';
export const DEFAULT_FRIENDBOT_URL =
  process.env.STELLAR_FRIENDBOT_URL?.trim() || 'https://friendbot.stellar.org';
export const DEFAULT_NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE?.trim() || Networks.TESTNET;

export function getExplorerTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function getExplorerAccountUrl(publicKey: string): string {
  return `https://stellar.expert/explorer/testnet/account/${publicKey}`;
}

export function createHorizonServer(horizonUrl = DEFAULT_HORIZON_URL): Horizon.Server {
  return new Horizon.Server(horizonUrl);
}

export interface WalletLoadResult {
  keypair: Keypair;
  source: 'env' | 'state-file' | 'generated';
}

/**
 * Loads a Stellar Testnet Keypair from an env var or local state file,
 * or creates and persists a fresh Keypair if neither exists.
 */
export function loadOrCreateWallet(
  stateFilePath?: string,
  envSecret?: string,
): WalletLoadResult {
  if (envSecret && envSecret.trim()) {
    if (!StrKey.isValidEd25519SecretSeed(envSecret.trim())) {
      throw new Error('Provided Stellar secret seed is not a valid Ed25519 S... key');
    }
    return {
      keypair: Keypair.fromSecret(envSecret.trim()),
      source: 'env',
    };
  }

  if (stateFilePath && fs.existsSync(stateFilePath)) {
    const raw = JSON.parse(fs.readFileSync(stateFilePath, 'utf8')) as { secret?: string };
    if (raw.secret && StrKey.isValidEd25519SecretSeed(raw.secret)) {
      return {
        keypair: Keypair.fromSecret(raw.secret),
        source: 'state-file',
      };
    }
  }

  const keypair = Keypair.random();
  if (stateFilePath) {
    fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
    fs.writeFileSync(
      stateFilePath,
      JSON.stringify(
        {
          publicKey: keypair.publicKey(),
          secret: keypair.secret(),
          network: 'testnet',
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      { encoding: 'utf8', mode: 0o600 },
    );
  }
  return { keypair, source: 'generated' };
}

export interface AccountBalanceInfo {
  publicKey: string;
  exists: boolean;
  balanceXlm: string;
  sequence?: string;
  explorerUrl: string;
}

export async function getNativeBalance(
  publicKey: string,
  horizonUrl = DEFAULT_HORIZON_URL,
): Promise<AccountBalanceInfo> {
  const server = createHorizonServer(horizonUrl);
  try {
    const account = await server.loadAccount(publicKey);
    const native = account.balances.find((b) => b.asset_type === 'native');
    return {
      publicKey,
      exists: true,
      balanceXlm: native ? native.balance : '0.0000000',
      sequence: account.sequenceNumber(),
      explorerUrl: getExplorerAccountUrl(publicKey),
    };
  } catch (err: unknown) {
    const status =
      (err as { response?: { status?: number } })?.response?.status ??
      (err as { status?: number })?.status;
    if (status === 404) {
      return {
        publicKey,
        exists: false,
        balanceXlm: '0.0000000',
        explorerUrl: getExplorerAccountUrl(publicKey),
      };
    }
    throw err;
  }
}

export interface FriendbotFundResult {
  publicKey: string;
  funded: boolean;
  alreadyFunded: boolean;
  txHash?: string;
  explorerUrl?: string;
  balanceXlm: string;
}

/**
 * Funds a Stellar Testnet account via the official SDF Testnet Friendbot (10,000 XLM).
 * Gracefully handles accounts that are already funded.
 */
export async function fundAccountWithFriendbot(
  publicKey: string,
  options?: { horizonUrl?: string; friendbotUrl?: string },
): Promise<FriendbotFundResult> {
  const horizonUrl = options?.horizonUrl ?? DEFAULT_HORIZON_URL;
  const friendbotUrl = options?.friendbotUrl ?? DEFAULT_FRIENDBOT_URL;

  const current = await getNativeBalance(publicKey, horizonUrl);
  if (current.exists) {
    return {
      publicKey,
      funded: true,
      alreadyFunded: true,
      balanceXlm: current.balanceXlm,
    };
  }

  const url = `${friendbotUrl.replace(/\/$/, '')}/?addr=${encodeURIComponent(publicKey)}`;
  const response = await fetch(url, { method: 'GET' });
  const bodyText = await response.text();

  if (!response.ok) {
    // Handle race condition where account was funded moments ago
    if (bodyText.toLowerCase().includes('createaccountalreadyexist')) {
      const refreshed = await getNativeBalance(publicKey, horizonUrl);
      return {
        publicKey,
        funded: true,
        alreadyFunded: true,
        balanceXlm: refreshed.balanceXlm,
      };
    }
    throw new Error(`Friendbot funding failed (${response.status}): ${bodyText.slice(0, 300)}`);
  }

  let txHash: string | undefined;
  try {
    const parsed = JSON.parse(bodyText) as { hash?: string };
    txHash = parsed.hash;
  } catch {
    // Some friendbot responses may omit JSON body
  }

  const refreshed = await getNativeBalance(publicKey, horizonUrl);
  return {
    publicKey,
    funded: true,
    alreadyFunded: false,
    txHash,
    explorerUrl: txHash ? getExplorerTxUrl(txHash) : undefined,
    balanceXlm: refreshed.balanceXlm,
  };
}

export interface StellarPaymentSubmission {
  txHash: string;
  ledger: number;
  sourceAccount: string;
  destination: string;
  amountXlm: string;
  memo: string;
  feePaidStroops: string;
  explorerUrl: string;
}

/**
 * Builds, signs, and submits a native XLM payment (with exact x402 invoice Text Memo)
 * to Stellar Testnet via Horizon.
 */
export async function submitNativePayment(params: {
  senderKeypair: Keypair;
  destination: string;
  amountXlm: string;
  memo: string;
  horizonUrl?: string;
  networkPassphrase?: string;
  timeoutSeconds?: number;
}): Promise<StellarPaymentSubmission> {
  const horizonUrl = params.horizonUrl ?? DEFAULT_HORIZON_URL;
  const networkPassphrase = params.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
  const server = createHorizonServer(horizonUrl);

  const normalizedAmount = stroopsToXlm(xlmToStroops(params.amountXlm));
  if (!StrKey.isValidEd25519PublicKey(params.destination)) {
    throw new Error(`Invalid Stellar destination address: ${params.destination}`);
  }
  if (Buffer.byteLength(params.memo, 'utf8') > 28) {
    throw new Error(`Stellar Text Memo exceeds 28 bytes: "${params.memo}"`);
  }

  const sourceAccount = await server.loadAccount(params.senderKeypair.publicKey());

  // Determine a fast inclusion fee using live fee_stats with safe cap
  let fee = String(Number(BASE_FEE) * 2);
  try {
    const feeStats = await server.feeStats();
    const p50 = Number(feeStats.fee_charged.p50 || BASE_FEE);
    fee = String(Math.min(Math.max(p50, Number(BASE_FEE)), 5000));
  } catch {
    // Fallback to 2x BASE_FEE (200 stroops = 0.00002 XLM)
  }

  const transaction = new TransactionBuilder(sourceAccount, {
    fee,
    networkPassphrase,
  })
    .addOperation(
      Operation.payment({
        destination: params.destination,
        asset: Asset.native(),
        amount: normalizedAmount,
      }),
    )
    .addMemo(Memo.text(params.memo))
    .setTimeout(params.timeoutSeconds ?? 45)
    .build();

  transaction.sign(params.senderKeypair);

  const submitted = await server.submitTransaction(transaction);
  return {
    txHash: submitted.hash,
    ledger: submitted.ledger,
    sourceAccount: params.senderKeypair.publicKey(),
    destination: params.destination,
    amountXlm: normalizedAmount,
    memo: params.memo,
    feePaidStroops: fee,
    explorerUrl: getExplorerTxUrl(submitted.hash),
  };
}

export interface StellarNetworkPulse {
  network: 'stellar:testnet';
  horizonUrl: string;
  horizonVersion: string;
  coreVersion: string;
  latestLedger: number;
  recentLedgersAnalyzed: number;
  avgLedgerCloseSeconds: number;
  totalSuccessfulTxsWindow: number;
  totalOperationsWindow: number;
  baseFeeStroops: number;
  medianChargedFeeStroops: number;
  p90ChargedFeeStroops: number;
  congestionLevel: 'LOW' | 'MODERATE' | 'HIGH';
  agentSettlementReadiness: 'OPTIMAL' | 'DEGRADED';
  capturedAt: string;
}

/**
 * Fetches live Stellar Testnet ledger and fee telemetry directly from Horizon.
 */
export async function fetchStellarNetworkPulse(
  horizonUrl = DEFAULT_HORIZON_URL,
): Promise<StellarNetworkPulse> {
  const server = createHorizonServer(horizonUrl);
  const [rootRes, ledgersRes, feeStats] = await Promise.all([
    fetch(horizonUrl).then((r) => r.json() as Promise<Record<string, unknown>>),
    server.ledgers().order('desc').limit(6).call(),
    server.feeStats(),
  ]);

  const records = ledgersRes.records;
  let totalTxs = 0;
  let totalOps = 0;
  for (const l of records) {
    totalTxs += l.successful_transaction_count;
    totalOps += l.operation_count;
  }

  let avgCloseSec = 5.0;
  if (records.length >= 2) {
    const newest = Date.parse(records[0]!.closed_at);
    const oldest = Date.parse(records[records.length - 1]!.closed_at);
    if (!Number.isNaN(newest) && !Number.isNaN(oldest) && newest > oldest) {
      avgCloseSec = Number(((newest - oldest) / 1000 / (records.length - 1)).toFixed(2));
    }
  }

  const baseFee = Number(records[0]?.base_fee_in_stroops ?? 100);
  const medianFee = Number(feeStats.fee_charged.p50 ?? baseFee);
  const p90Fee = Number(feeStats.fee_charged.p90 ?? baseFee);

  const congestionLevel: 'LOW' | 'MODERATE' | 'HIGH' =
    p90Fee <= 200 ? 'LOW' : p90Fee <= 1000 ? 'MODERATE' : 'HIGH';

  return {
    network: 'stellar:testnet',
    horizonUrl,
    horizonVersion: String(rootRes.horizon_version ?? 'unknown'),
    coreVersion: String(rootRes.core_version ?? 'unknown'),
    latestLedger: Number(records[0]?.sequence ?? rootRes.history_latest_ledger ?? 0),
    recentLedgersAnalyzed: records.length,
    avgLedgerCloseSeconds: avgCloseSec,
    totalSuccessfulTxsWindow: totalTxs,
    totalOperationsWindow: totalOps,
    baseFeeStroops: baseFee,
    medianChargedFeeStroops: medianFee,
    p90ChargedFeeStroops: p90Fee,
    congestionLevel,
    agentSettlementReadiness: avgCloseSec <= 10 && congestionLevel !== 'HIGH' ? 'OPTIMAL' : 'DEGRADED',
    capturedAt: new Date().toISOString(),
  };
}
