import crypto from 'node:crypto';
import type { Keypair } from '@stellar/stellar-sdk';
import { z } from 'zod';
import type { EndpointCatalogItem } from '../types.js';
import { fetchStellarNetworkPulse, type StellarNetworkPulse } from '../stellar/network.js';

export const ENDPOINT_CATALOG: EndpointCatalogItem[] = [
  {
    path: '/api/v1/audit-site',
    method: 'POST',
    priceXlm: '0.2500000',
    description:
      'Metered web security, SEO, and accessibility audit for any public URL or raw HTML snapshot.',
    category: 'security',
    sampleBody: { url: 'https://stellar.org' },
  },
  {
    path: '/api/v1/stellar-pulse',
    method: 'GET',
    priceXlm: '0.1500000',
    description:
      'Live Stellar Testnet ledger throughput, base/p90 fee pressure, and agent settlement readiness telemetry.',
    category: 'telemetry',
  },
  {
    path: '/api/v1/verify-quote',
    method: 'POST',
    priceXlm: '0.1000000',
    description:
      'Cryptographically signed Ed25519 merchant SLA & price quote attestation verifiable with Stellar Keypair.',
    category: 'attestation',
    sampleBody: {
      vendor: 'sky-labs-compute',
      task: 'Run 128-token structured security audit',
      quotedPriceXlm: '0.2500000',
      slaSeconds: 15,
    },
  },
  {
    path: '/api/v1/deep-research',
    method: 'POST',
    priceXlm: '5.0000000',
    description:
      'High-cost deep synthesis endpoint (5.00 XLM) — designed to test Agent Spend-Policy Firewall blocking above per-call caps.',
    category: 'guardrail-test',
    sampleBody: { topic: 'Stellar x402 autonomous agent micro-commerce economics' },
  },
];

const auditInputSchema = z.object({
  url: z.string().url().optional(),
  html: z.string().min(1).max(200_000).optional(),
});

const quoteInputSchema = z.object({
  vendor: z.string().min(1).max(120).default('orbitpay-merchant'),
  task: z.string().min(1).max(500).default('Autonomous agent micro-task'),
  quotedPriceXlm: z.string().min(1).max(32).default('0.2500000'),
  slaSeconds: z.number().int().min(1).max(86_400).default(15),
  nonce: z.string().max(128).optional(),
});

const deepResearchInputSchema = z.object({
  topic: z.string().min(2).max(300).default('Stellar autonomous agent commerce'),
});

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  const match172 = /^172\.(\d+)\./.exec(host);
  if (match172 && Number(match172[1]) >= 16 && Number(match172[1]) <= 31) {
    return true;
  }
  return false;
}

export interface SiteAuditCheck {
  id: string;
  label: string;
  passed: boolean;
  weight: number;
  detail: string;
}

export interface SiteAuditReport {
  target: string;
  mode: 'live-fetch' | 'html-snapshot';
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  httpStatus?: number;
  fetchLatencyMs?: number;
  checks: SiteAuditCheck[];
  recommendations: string[];
  auditedAt: string;
}

/**
 * Performs a real HTTP header + HTML security, SEO, and accessibility audit.
 */
export async function runSiteAudit(rawBody: unknown): Promise<SiteAuditReport> {
  const parsed = auditInputSchema.parse(rawBody ?? {});
  let html = parsed.html ?? '';
  let target = parsed.url ?? 'inline-html-snapshot';
  let mode: 'live-fetch' | 'html-snapshot' = parsed.url ? 'live-fetch' : 'html-snapshot';
  let httpStatus: number | undefined;
  let fetchLatencyMs: number | undefined;
  const headersMap = new Map<string, string>();
  let isHttps = false;

  if (parsed.url) {
    const parsedUrl = new URL(parsed.url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Only http:// and https:// URLs are supported');
    }
    if (isPrivateOrLocalHostname(parsedUrl.hostname)) {
      throw new Error(`SSRF protection: refusing to fetch private or loopback host "${parsedUrl.hostname}"`);
    }
    isHttps = parsedUrl.protocol === 'https:';

    const start = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const response = await fetch(parsedUrl.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': 'OrbitPay-x402-Auditor/1.0 (+https://stellar.org)' },
      });
      clearTimeout(timer);
      fetchLatencyMs = Date.now() - start;
      httpStatus = response.status;
      response.headers.forEach((value, key) => headersMap.set(key.toLowerCase(), value));
      html = (await response.text()).slice(0, 150_000);
    } catch (err: unknown) {
      fetchLatencyMs = Date.now() - start;
      if (parsed.html) {
        mode = 'html-snapshot';
        html = parsed.html;
      } else {
        throw new Error(
          `Failed to fetch ${parsed.url}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } else if (!html) {
    html =
      '<!doctype html><html lang="en"><head><title>Sample</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main><h1>Sample</h1></main></body></html>';
    target = 'default-sample-html';
  }

  const hasTitle = /<title[^>]*>[^<]+<\/title>/i.test(html);
  const hasMetaDesc = /<meta[^>]+name=["']description["'][^>]*>/i.test(html);
  const hasViewport = /<meta[^>]+name=["']viewport["'][^>]*>/i.test(html);
  const hasLangAttr = /<html[^>]+lang=["'][^"']+["']/i.test(html);
  const hasMainLandmark = /<main[\s>]/i.test(html);
  const hasH1 = /<h1[\s>]/i.test(html);
  const hasCsp = headersMap.has('content-security-policy');
  const hasHsts = headersMap.has('strict-transport-security');
  const hasFrameGuard =
    headersMap.has('x-frame-options') ||
    (headersMap.get('content-security-policy') ?? '').toLowerCase().includes('frame-ancestors');

  const checks: SiteAuditCheck[] = [
    {
      id: 'https',
      label: 'HTTPS Transport',
      passed: mode === 'html-snapshot' ? true : isHttps,
      weight: 15,
      detail:
        mode === 'html-snapshot'
          ? 'Skipped for raw HTML snapshot'
          : isHttps
            ? 'Served over HTTPS'
            : 'Insecure HTTP scheme detected',
    },
    {
      id: 'hsts',
      label: 'Strict-Transport-Security (HSTS)',
      passed: mode === 'html-snapshot' ? true : hasHsts,
      weight: 10,
      detail:
        mode === 'html-snapshot'
          ? 'Header check skipped for inline HTML'
          : hasHsts
            ? `Present (${headersMap.get('strict-transport-security')?.slice(0, 60)})`
            : 'Missing Strict-Transport-Security header',
    },
    {
      id: 'csp',
      label: 'Content-Security-Policy (CSP)',
      passed: mode === 'html-snapshot' ? true : hasCsp,
      weight: 15,
      detail:
        mode === 'html-snapshot'
          ? 'Header check skipped for inline HTML'
          : hasCsp
            ? 'CSP header present'
            : 'Missing Content-Security-Policy header',
    },
    {
      id: 'clickjacking',
      label: 'Clickjacking Protection',
      passed: mode === 'html-snapshot' ? true : hasFrameGuard,
      weight: 10,
      detail:
        mode === 'html-snapshot'
          ? 'Header check skipped for inline HTML'
          : hasFrameGuard
            ? 'X-Frame-Options or CSP frame-ancestors present'
            : 'No X-Frame-Options or CSP frame-ancestors header found',
    },
    {
      id: 'title',
      label: 'Document <title>',
      passed: hasTitle,
      weight: 10,
      detail: hasTitle ? 'Non-empty <title> detected' : 'Missing <title> tag',
    },
    {
      id: 'meta-description',
      label: 'SEO Meta Description',
      passed: hasMetaDesc,
      weight: 10,
      detail: hasMetaDesc ? 'Meta description present' : 'Missing <meta name="description">',
    },
    {
      id: 'viewport',
      label: 'Responsive Viewport Meta',
      passed: hasViewport,
      weight: 10,
      detail: hasViewport ? 'Viewport meta configured' : 'Missing <meta name="viewport">',
    },
    {
      id: 'html-lang',
      label: 'Document Language (a11y)',
      passed: hasLangAttr,
      weight: 10,
      detail: hasLangAttr ? '<html lang="..."> attribute set' : 'Missing lang attribute on <html>',
    },
    {
      id: 'landmarks',
      label: 'Semantic <main> & <h1> (a11y)',
      passed: hasMainLandmark && hasH1,
      weight: 10,
      detail:
        hasMainLandmark && hasH1
          ? 'Both <main> landmark and <h1> heading present'
          : `Missing ${!hasMainLandmark ? '<main>' : ''}${!hasMainLandmark && !hasH1 ? ' and ' : ''}${!hasH1 ? '<h1>' : ''}`,
    },
  ];

  const score = checks.reduce((acc, c) => acc + (c.passed ? c.weight : 0), 0);
  const grade: SiteAuditReport['grade'] =
    score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';

  const recommendations = checks
    .filter((c) => !c.passed)
    .map((c) => `[${c.label}] ${c.detail}`);

  return {
    target,
    mode,
    score,
    grade,
    httpStatus,
    fetchLatencyMs,
    checks,
    recommendations,
    auditedAt: new Date().toISOString(),
  };
}

export async function runStellarPulse(horizonUrl: string): Promise<StellarNetworkPulse> {
  return fetchStellarNetworkPulse(horizonUrl);
}

export interface SignedQuoteAttestation {
  attestationId: string;
  canonicalPayload: {
    vendor: string;
    task: string;
    quotedPriceXlm: string;
    slaSeconds: number;
    nonce: string;
    issuedAt: string;
  };
  sha256DigestHex: string;
  merchantPublicKey: string;
  signatureAlgorithm: 'Ed25519 (Stellar Keypair)';
  signatureBase64: string;
  signatureVerifiedLocally: boolean;
}

/**
 * Signs a deterministic SLA/price quote using the Gateway's Stellar Ed25519 Keypair.
 * Downstream AI agents can verify the signature offline using `Keypair.fromPublicKey(merchantPublicKey).verify(...)`.
 */
export function runVerifyQuote(rawBody: unknown, merchantKeypair: Keypair): SignedQuoteAttestation {
  const input = quoteInputSchema.parse(rawBody ?? {});
  const canonicalPayload = {
    vendor: input.vendor,
    task: input.task,
    quotedPriceXlm: input.quotedPriceXlm,
    slaSeconds: input.slaSeconds,
    nonce: input.nonce ?? crypto.randomBytes(8).toString('hex'),
    issuedAt: new Date().toISOString(),
  };

  const canonicalBytes = Buffer.from(JSON.stringify(canonicalPayload), 'utf8');
  const digest = crypto.createHash('sha256').update(canonicalBytes).digest();
  const signature = merchantKeypair.sign(digest);
  const verified = merchantKeypair.verify(digest, signature);

  return {
    attestationId: `att_${crypto.randomBytes(6).toString('hex')}`,
    canonicalPayload,
    sha256DigestHex: digest.toString('hex'),
    merchantPublicKey: merchantKeypair.publicKey(),
    signatureAlgorithm: 'Ed25519 (Stellar Keypair)',
    signatureBase64: Buffer.from(signature).toString('base64'),
    signatureVerifiedLocally: verified,
  };
}

export interface DeepResearchResult {
  topic: string;
  tier: 'premium-5xlm';
  executiveSummary: string;
  keyFindings: string[];
  generatedAt: string;
}

export function runDeepResearch(rawBody: unknown): DeepResearchResult {
  const input = deepResearchInputSchema.parse(rawBody ?? {});
  return {
    topic: input.topic,
    tier: 'premium-5xlm',
    executiveSummary: `High-tier metered synthesis unlocked for "${input.topic}". Stellar's ~5s ledger finality and 100-stroop (0.00001 XLM) base fees make per-request HTTP 402 agent commerce viable down to sub-cent granularity without credit card minimums or prepaid API keys.`,
    keyFindings: [
      'Sub-cent settlement economics: Stellar base fee (~0.00001 XLM) is orders of magnitude lower than traditional card interchange ($0.30 + 2.9%).',
      'Zero-onboarding agent identity: Any autonomous agent with an Ed25519 Keypair can discover pricing via HTTP 402 and pay per call without manual OAuth/API key provisioning.',
      'Pre-sign policy firewalls (per-call cap, 24h budget, endpoint allowlists) prevent prompt-injection or runaway-loop wallet drains.',
    ],
    generatedAt: new Date().toISOString(),
  };
}
