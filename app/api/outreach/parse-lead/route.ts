/**
 * Qorax :: Outreach — Lead Parser Engine
 *
 * Route Handler (Next.js App Router), runs on Cloudflare edge runtime via
 * open-next. Extracts OG tags, theme-color, favicon, email and phone from a
 * target site and optionally inserts the result into qorax_outreach_leads.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import type {
  OutreachLead,
  OutreachLeadInsert,
  ParseLeadRequest,
  ParseLeadResponse,
  ParsedLeadMetadata,
} from '@/src/types/outreach';

export const runtime = 'edge';

// -----------------------------------------------------------------------------
// Config
// -----------------------------------------------------------------------------

const FETCH_TIMEOUT_MS = 8000;
const MAX_HTML_BYTES = 1_500_000;
const CONTACT_PAGE_PATHS = ['/contact', '/contact-us', '/contacts', '/about', '/about-us'];

const BLOCKED_HOST_FRAGMENTS = [
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'youtube.com',
  'yelp.com',
  'yellowpages.com',
  'tripadvisor.com',
  'google.com/maps',
];

const LOW_VALUE_EMAIL_PREFIXES = ['noreply', 'no-reply', 'donotreply', 'privacy', 'legal'];

// -----------------------------------------------------------------------------
// Env bindings
// -----------------------------------------------------------------------------

interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
}

function getEnv(): Env {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY env vars');
  }

  return { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY };
}

// -----------------------------------------------------------------------------
// Fetch helper with timeout
// -----------------------------------------------------------------------------

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; QoraxOutreachBot/1.0; +https://qorax.dev/bot)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return await res.text();

  const decoder = new TextDecoder();
  let received = 0;
  let html = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    html += decoder.decode(value, { stream: true });
    if (received >= maxBytes) {
      await reader.cancel();
      break;
    }
  }
  return html;
}

// -----------------------------------------------------------------------------
// HTML metadata extraction
// -----------------------------------------------------------------------------

function matchTag(html: string, regex: RegExp): string | null {
  const m = html.match(regex);
  return m ? decodeHtmlEntities(m[1].trim()) : null;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractMetaContent(html: string, attr: 'name' | 'property', key: string): string | null {
  const pattern1 = new RegExp(
    `<meta[^>]+${attr}=["']${key}["'][^>]+content=["']([^"']*)["']`,
    'i'
  );
  const pattern2 = new RegExp(
    `<meta[^>]+content=["']([^"']*)["'][^>]+${attr}=["']${key}["']`,
    'i'
  );
  return matchTag(html, pattern1) ?? matchTag(html, pattern2);
}

function extractTitle(html: string): string | null {
  return matchTag(html, /<title[^>]*>([^<]*)<\/title>/i);
}

function extractThemeColor(html: string): string | null {
  return extractMetaContent(html, 'name', 'theme-color');
}

function extractOpenGraph(html: string) {
  return {
    ogTitle: extractMetaContent(html, 'property', 'og:title'),
    ogDescription: extractMetaContent(html, 'property', 'og:description'),
    ogImage: extractMetaContent(html, 'property', 'og:image'),
    metaDescription: extractMetaContent(html, 'name', 'description'),
  };
}

// -----------------------------------------------------------------------------
// Email extraction
// -----------------------------------------------------------------------------

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const MAILTO_REGEX = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;

function extractEmails(html: string): string[] {
  const found = new Set<string>();

  for (const m of html.matchAll(MAILTO_REGEX)) {
    found.add(m[1].toLowerCase());
  }

  for (const m of html.matchAll(EMAIL_REGEX)) {
    found.add(m[0].toLowerCase());
  }

  return [...found].filter((email) => {
    if (/\.(png|jpg|jpeg|gif|svg|webp)$/i.test(email)) return false;
    const prefix = email.split('@')[0];
    if (LOW_VALUE_EMAIL_PREFIXES.some((p) => prefix.startsWith(p))) return false;
    return true;
  });
}

function pickBestEmail(emails: string[]): string | null {
  if (emails.length === 0) return null;
  const preferredOrder = ['info', 'contact', 'hello', 'sales', 'office', 'support'];
  for (const pref of preferredOrder) {
    const match = emails.find((e) => e.startsWith(`${pref}@`));
    if (match) return match;
  }
  return emails[0];
}

// -----------------------------------------------------------------------------
// Phone extraction
// -----------------------------------------------------------------------------

const PHONE_REGEX = /(?:\+?\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]?\d{3}[\s.-]?\d{2,4}[\s.-]?\d{0,4}/g;

function extractPhone(html: string): string | null {
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ');
  const candidates = text.match(PHONE_REGEX) ?? [];
  const plausible = candidates
    .map((c) => c.trim())
    .filter((c) => c.replace(/\D/g, '').length >= 7 && c.replace(/\D/g, '').length <= 15);
  return plausible[0] ?? null;
}

// -----------------------------------------------------------------------------
// Domain / filtering helpers
// -----------------------------------------------------------------------------

function getDomain(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
}

function isBlockedDomain(domain: string): boolean {
  return BLOCKED_HOST_FRAGMENTS.some((frag) => domain.includes(frag));
}

function favIconUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
}

function guessCompanyName(title: string | null, ogTitle: string | null, domain: string): string {
  const raw = ogTitle || title;
  if (raw) {
    return raw.split(/[|\-–—]/)[0].trim();
  }
  return domain
    .split('.')[0]
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// -----------------------------------------------------------------------------
// Core parse routine
// -----------------------------------------------------------------------------

async function parseSite(targetUrl: string): Promise<ParsedLeadMetadata> {
  const domain = getDomain(targetUrl);

  const homeRes = await fetchWithTimeout(targetUrl, FETCH_TIMEOUT_MS);
  if (!homeRes.ok) {
    throw new Error(`Failed to fetch ${targetUrl}: HTTP ${homeRes.status}`);
  }
  const homeHtml = await readBodyCapped(homeRes, MAX_HTML_BYTES);

  const title = extractTitle(homeHtml);
  const { ogTitle, ogDescription, ogImage, metaDescription } = extractOpenGraph(homeHtml);
  const themeColor = extractThemeColor(homeHtml);

  let emails = extractEmails(homeHtml);
  let phone = extractPhone(homeHtml);

  if (emails.length === 0 || !phone) {
    for (const path of CONTACT_PAGE_PATHS) {
      try {
        const contactUrl = new URL(path, targetUrl).toString();
        const contactRes = await fetchWithTimeout(contactUrl, FETCH_TIMEOUT_MS);
        if (!contactRes.ok) continue;
        const contactHtml = await readBodyCapped(contactRes, MAX_HTML_BYTES);

        if (emails.length === 0) emails = extractEmails(contactHtml);
        if (!phone) phone = extractPhone(contactHtml);

        if (emails.length > 0 && phone) break;
      } catch {
        continue;
      }
    }
  }

  return {
    domain,
    source_url: targetUrl,
    title,
    meta_description: metaDescription,
    og_title: ogTitle,
    og_description: ogDescription,
    og_image_url: ogImage,
    theme_color: themeColor,
    logo_url: favIconUrl(domain),
    contact_email: pickBestEmail(emails),
    phone,
  };
}

// -----------------------------------------------------------------------------
// Route handler
// -----------------------------------------------------------------------------

export async function POST(request: NextRequest): Promise<NextResponse<ParseLeadResponse>> {
  // TODO: wire in the same auth check used by other authenticated routes
  // (see middleware.ts) — reject with 401 if no valid session.

  let body: ParseLeadRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body.url) {
    return NextResponse.json({ success: false, error: 'Missing "url"' }, { status: 400 });
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(body.url);
    if (!['http:', 'https:'].includes(targetUrl.protocol)) {
      throw new Error('Only http/https URLs are allowed');
    }
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid URL' }, { status: 400 });
  }

  const domain = getDomain(targetUrl.toString());
  if (isBlockedDomain(domain)) {
    return NextResponse.json(
      { success: false, error: `Domain "${domain}" is a blocked directory/social platform` },
      { status: 422 }
    );
  }

  let metadata: ParsedLeadMetadata;
  try {
    metadata = await parseSite(targetUrl.toString());
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown parse error';
    return NextResponse.json({ success: false, error: message }, { status: 502 });
  }

  const shouldPersist = body.persist !== false;
  if (!shouldPersist) {
    return NextResponse.json({ success: true, metadata });
  }

  try {
    const env = getEnv();
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    const companyName = guessCompanyName(metadata.title, metadata.og_title, metadata.domain);

    const insertPayload: OutreachLeadInsert = {
      domain: metadata.domain,
      source_url: metadata.source_url,
      keyword_id: body.keyword_id ?? null,
      company_name: companyName,
      title: metadata.title,
      meta_description: metadata.meta_description,
      og_title: metadata.og_title,
      og_description: metadata.og_description,
      og_image_url: metadata.og_image_url,
      theme_color: metadata.theme_color,
      logo_url: metadata.logo_url,
      contact_email: metadata.contact_email,
      phone: metadata.phone,
      status: 'new',
      parsed_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('qorax_outreach_leads')
      .upsert(insertPayload, { onConflict: 'user_id,domain', ignoreDuplicates: false })
      .select()
      .single<OutreachLead>();

    if (error) {
      return NextResponse.json(
        { success: false, metadata, error: `DB insert failed: ${error.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, lead: data, metadata });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown DB error';
    return NextResponse.json({ success: false, metadata, error: message }, { status: 500 });
  }
}
