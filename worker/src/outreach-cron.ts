/**
 * Qorax :: Outreach — Daily Lead Discovery Cron
 *
 * Lives in worker/ so it deploys with the existing Worker (same wrangler
 * config as the monitoring cron). See integration notes at the bottom for
 * how to wire this into worker/src/index.ts.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  GoogleSearchParams,
  GoogleSearchResponse,
  GoogleSearchResultItem,
  OutreachDiscoveryRunResult,
  OutreachKeyword,
  OutreachLeadInsert,
} from '../../src/types/outreach';

// -----------------------------------------------------------------------------
// Env bindings
// -----------------------------------------------------------------------------

export interface OutreachCronEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  GOOGLE_CSE_API_KEY: string;
  GOOGLE_CSE_CX: string;
  EXISTING_QORAX_DOMAINS?: string;
}

// -----------------------------------------------------------------------------
// Config
// -----------------------------------------------------------------------------

const MAX_QUERIES_PER_RUN = 80;
const RESULTS_PER_QUERY = 10;

const BLOCKED_HOST_FRAGMENTS = [
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'youtube.com',
  'pinterest.com',
  'yelp.com',
  'yellowpages.com',
  'tripadvisor.com',
  'google.com',
  'wikipedia.org',
  'indeed.com',
  'glassdoor.com',
  'crunchbase.com',
];

// -----------------------------------------------------------------------------
// Supabase helpers
// -----------------------------------------------------------------------------

function getSupabaseClient(env: OutreachCronEnv): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
}

async function loadActiveKeywords(
  supabase: SupabaseClient,
  limit: number
): Promise<OutreachKeyword[]> {
  const { data, error } = await supabase
    .from('qorax_outreach_keywords')
    .select('*')
    .eq('is_active', true)
    .order('last_run_at', { ascending: true, nullsFirst: true })
    .limit(limit);

  if (error) throw new Error(`Failed to load keywords: ${error.message}`);
  return (data ?? []) as OutreachKeyword[];
}

async function loadExistingQoraxDomains(
  supabase: SupabaseClient,
  fallbackFromEnv: string | undefined
): Promise<Set<string>> {
  try {
    const { data, error } = await supabase.from('sites').select('domain');
    if (!error && data) {
      return new Set(data.map((r: { domain: string }) => normalizeDomain(r.domain)));
    }
  } catch {
    // table may not exist under this name — fall through to env fallback
  }

  const fallback = (fallbackFromEnv ?? '')
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean)
    .map(normalizeDomain);

  return new Set(fallback);
}

async function loadKnownLeadDomains(
  supabase: SupabaseClient,
  domains: string[]
): Promise<Set<string>> {
  if (domains.length === 0) return new Set();
  const { data, error } = await supabase
    .from('qorax_outreach_leads')
    .select('domain')
    .in('domain', domains);

  if (error) throw new Error(`Failed to check existing leads: ${error.message}`);
  return new Set((data ?? []).map((r: { domain: string }) => r.domain));
}

// -----------------------------------------------------------------------------
// Google Custom Search
// -----------------------------------------------------------------------------

async function googleCustomSearch(params: GoogleSearchParams): Promise<GoogleSearchResponse> {
  const url = new URL('https://www.googleapis.com/customsearch/v1');
  url.searchParams.set('key', params.apiKey);
  url.searchParams.set('cx', params.cx);
  url.searchParams.set('q', params.query);
  url.searchParams.set('num', String(params.num ?? RESULTS_PER_QUERY));
  if (params.start) url.searchParams.set('start', String(params.start));

  const res = await fetch(url.toString(), {
    headers: { Accept: 'application/json' },
  });

  const json = (await res.json()) as GoogleSearchResponse;

  if (!res.ok || json.error) {
    throw new Error(
      `Google CSE error (${res.status}): ${json.error?.message ?? 'unknown error'}`
    );
  }

  return json;
}

// -----------------------------------------------------------------------------
// Filtering
// -----------------------------------------------------------------------------

function normalizeDomain(input: string): string {
  try {
    const hostname = input.includes('://') ? new URL(input).hostname : input;
    return hostname.replace(/^www\./, '').toLowerCase().trim();
  } catch {
    return input.replace(/^www\./, '').toLowerCase().trim();
  }
}

function isBlockedDomain(domain: string): boolean {
  return BLOCKED_HOST_FRAGMENTS.some((frag) => domain.includes(frag));
}

interface FilterResult {
  accepted: Array<{ domain: string; item: GoogleSearchResultItem }>;
  filteredCount: number;
}

function filterResults(
  items: GoogleSearchResultItem[],
  existingQoraxDomains: Set<string>,
  alreadyKnownLeadDomains: Set<string>
): FilterResult {
  const accepted: FilterResult['accepted'] = [];
  const seenInBatch = new Set<string>();
  let filteredCount = 0;

  for (const item of items) {
    if (!item.link) {
      filteredCount++;
      continue;
    }

    const domain = normalizeDomain(item.link);

    const isDuplicateInBatch = seenInBatch.has(domain);
    const isBlocked = isBlockedDomain(domain);
    const isExistingTarget = existingQoraxDomains.has(domain);
    const isAlreadyLead = alreadyKnownLeadDomains.has(domain);

    if (isDuplicateInBatch || isBlocked || isExistingTarget || isAlreadyLead) {
      filteredCount++;
      continue;
    }

    seenInBatch.add(domain);
    accepted.push({ domain, item });
  }

  return { accepted, filteredCount };
}

// -----------------------------------------------------------------------------
// Persist raw leads
// -----------------------------------------------------------------------------

async function insertDiscoveredLeads(
  supabase: SupabaseClient,
  keyword: OutreachKeyword,
  accepted: FilterResult['accepted']
): Promise<number> {
  if (accepted.length === 0) return 0;

  const rows: OutreachLeadInsert[] = accepted.map(({ domain, item }) => ({
    domain,
    source_url: item.link,
    keyword_id: keyword.id,
    user_id: keyword.user_id ?? undefined,
    company_name: item.title?.split(/[|\-–—]/)[0]?.trim() ?? null,
    meta_description: item.snippet ?? null,
    status: 'new',
  }));

  const { error, count } = await supabase
    .from('qorax_outreach_leads')
    .upsert(rows, { onConflict: 'user_id,domain', ignoreDuplicates: true, count: 'exact' });

  if (error) throw new Error(`Failed to insert leads for "${keyword.search_query}": ${error.message}`);
  return count ?? rows.length;
}

async function markKeywordRun(
  supabase: SupabaseClient,
  keyword: OutreachKeyword,
  resultCount: number
): Promise<void> {
  const { error } = await supabase
    .from('qorax_outreach_keywords')
    .update({
      last_run_at: new Date().toISOString(),
      last_run_result_count: resultCount,
      total_leads_found: keyword.total_leads_found + resultCount,
    })
    .eq('id', keyword.id);

  if (error) {
    console.error(`Failed to update keyword bookkeeping for ${keyword.id}: ${error.message}`);
  }
}

// -----------------------------------------------------------------------------
// Main discovery run
// -----------------------------------------------------------------------------

export async function runOutreachDiscovery(
  env: OutreachCronEnv
): Promise<OutreachDiscoveryRunResult[]> {
  const supabase = getSupabaseClient(env);
  const results: OutreachDiscoveryRunResult[] = [];

  const keywords = await loadActiveKeywords(supabase, MAX_QUERIES_PER_RUN);
  if (keywords.length === 0) {
    console.log('[outreach-cron] No active keywords, nothing to do.');
    return results;
  }

  const existingQoraxDomains = await loadExistingQoraxDomains(
    supabase,
    env.EXISTING_QORAX_DOMAINS
  );

  for (const keyword of keywords) {
    const errors: string[] = [];
    let totalFound = 0;
    let totalInserted = 0;
    let totalFiltered = 0;

    try {
      const searchResponse = await googleCustomSearch({
        query: keyword.search_query,
        apiKey: env.GOOGLE_CSE_API_KEY,
        cx: env.GOOGLE_CSE_CX,
        num: RESULTS_PER_QUERY,
      });

      const items = searchResponse.items ?? [];
      totalFound = items.length;

      const candidateDomains = items
        .filter((i) => !!i.link)
        .map((i) => normalizeDomain(i.link));
      const alreadyKnownLeadDomains = await loadKnownLeadDomains(supabase, candidateDomains);

      const { accepted, filteredCount } = filterResults(
        items,
        existingQoraxDomains,
        alreadyKnownLeadDomains
      );
      totalFiltered = filteredCount;

      totalInserted = await insertDiscoveredLeads(supabase, keyword, accepted);
      await markKeywordRun(supabase, keyword, totalInserted);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      errors.push(message);
      console.error(`[outreach-cron] Keyword "${keyword.search_query}" failed: ${message}`);
    }

    results.push({
      keywordId: keyword.id,
      query: keyword.search_query,
      totalFound,
      totalInserted,
      totalFiltered,
      errors,
    });
  }

  const totalNewLeads = results.reduce((sum, r) => sum + r.totalInserted, 0);
  console.log(
    `[outreach-cron] Done. ${keywords.length} keywords processed, ${totalNewLeads} new leads inserted.`
  );

  return results;
}

// -----------------------------------------------------------------------------
// INTEGRATION NOTES — read before wiring in:
//
// 1. Add a cron trigger to worker/wrangler.jsonc (or wherever your worker's
//    wrangler config lives):
//      { "triggers": { "crons": ["0 6 * * *"] } }
//
// 2. In worker/src/index.ts, import and call inside `scheduled`:
//      import { runOutreachDiscovery } from './outreach-cron';
//      export default {
//        async scheduled(event, env, ctx) {
//          if (event.cron === '0 6 * * *') {
//            ctx.waitUntil(runOutreachDiscovery(env));
//            return;
//          }
//          // ...existing monitoring cron logic...
//        },
//      };
//
// 3. Metadata enrichment (email/phone/OG) is deliberately NOT done here —
//    it happens via POST /api/outreach/parse-lead, called on-demand or in
//    small batches, to stay within Cloudflare's free-tier CPU limits.
//
// 4. Add secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//    GOOGLE_CSE_API_KEY, GOOGLE_CSE_CX via `wrangler secret put`.
// -----------------------------------------------------------------------------
