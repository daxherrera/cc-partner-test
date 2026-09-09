import { NextResponse } from 'next/server';
import { CC_COLLECTIONS } from '../../helius';

// This route holds the server-only Helius key, so it must not forward client
// JSON-RPC. It takes an intent plus a wallet and builds the upstream call here.
//
// It used to allowlist two method names and forward `params` verbatim, which
// let anyone hitting the deployed URL page through DAS on any wallet and drain
// the quota.

const MAX_BODY_BYTES = 1_024;
const MAX_UPSTREAM_BYTES = 4_000_000;
const UPSTREAM_TIMEOUT_MS = 10_000;
const RATE_LIMIT_REQUESTS = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const CACHE_TTL_MS = 15_000;
// DAS caps a page at 1000; the demo never pages past the first.
const SEARCH_LIMIT = 1_000;
const DEFAULT_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BASE58_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// Per-instance, so this is a brake on one client hammering one instance, not a
// global budget. A real quota guard needs a shared counter (Redis/KV).
const hits = new Map<string, { count: number; resetAt: number }>();
const cache = new Map<
  string,
  { body: string; contentType: string; expiresAt: number }
>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const seen = hits.get(ip);
  if (!seen || now > seen.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  seen.count += 1;
  return seen.count > RATE_LIMIT_REQUESTS;
}

function sweep(now: number): void {
  for (const [key, entry] of cache) {
    if (now > entry.expiresAt) cache.delete(key);
  }
  for (const [key, entry] of hits) {
    if (now > entry.resetAt) hits.delete(key);
  }
}

/** Stop reading once the response passes `cap`; null means it was too big. */
async function readCapped(res: Response, cap: number): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

type RpcCall = { method: string; params: unknown };

function buildCall(body: Record<string, unknown>): RpcCall | string {
  const wallet = typeof body.wallet === 'string' ? body.wallet : '';
  if (!BASE58_PUBKEY.test(wallet)) return 'wallet must be a base58 public key';

  if (body.action === 'ccAssets') {
    const collection = body.collection;
    if (collection !== 'metaplex' && collection !== 'core') {
      return "collection must be 'metaplex' or 'core'";
    }
    return {
      method: 'searchAssets',
      params: {
        ownerAddress: wallet,
        grouping: ['collection', CC_COLLECTIONS[collection]],
        limit: SEARCH_LIMIT,
        page: 1,
      },
    };
  }

  if (body.action === 'usdcBalance') {
    // Server-side so the mint is never caller-controlled.
    const mint = process.env.NEXT_PUBLIC_USDC_MINT ?? DEFAULT_USDC_MINT;
    return {
      method: 'getTokenAccountsByOwner',
      params: [wallet, { mint }, { encoding: 'jsonParsed' }],
    };
  }

  return "action must be 'ccAssets' or 'usdcBalance'";
}

export async function POST(req: Request) {
  const apiKey = process.env.HELIUS_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: 'HELIUS_API_KEY not set on the server' },
      { status: 500 },
    );
  }

  const now = Date.now();
  sweep(now);

  const ip = (req.headers.get('x-forwarded-for') ?? 'local').split(',')[0].trim();
  if (rateLimited(ip)) {
    return NextResponse.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': '60' } },
    );
  }

  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'body too large' }, { status: 413 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const call = buildCall(body);
  if (typeof call === 'string') {
    return NextResponse.json({ error: call }, { status: 400 });
  }

  const network =
    process.env.NEXT_PUBLIC_SOLANA_NETWORK === 'mainnet'
      ? 'mainnet'
      : 'devnet';

  const cacheKey = `${network}:${call.method}:${JSON.stringify(call.params)}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return new Response(cached.body, {
      status: 200,
      headers: { 'content-type': cached.contentType, 'x-cache': 'hit' },
    });
  }

  let upstream: Response;
  try {
    upstream = await fetch(
      `https://${network}.helius-rpc.com/?api-key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'cc-partner-test',
          method: call.method,
          params: call.params,
        }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      },
    );
  } catch {
    return NextResponse.json({ error: 'upstream timeout' }, { status: 504 });
  }

  const text = await readCapped(upstream, MAX_UPSTREAM_BYTES);
  if (text === null) {
    return NextResponse.json({ error: 'upstream response too large' }, {
      status: 502,
    });
  }

  // Belt and braces: the key travels in the query string, but never echo it.
  const safe = text.split(apiKey).join('[redacted]');
  const contentType =
    upstream.headers.get('content-type') ?? 'application/json';

  if (upstream.ok) {
    cache.set(cacheKey, {
      body: safe,
      contentType,
      expiresAt: now + CACHE_TTL_MS,
    });
  }

  return new Response(safe, {
    status: upstream.status,
    headers: { 'content-type': contentType, 'x-cache': 'miss' },
  });
}
