/**
 * Qorax :: Outreach / Lead Finder — shared TypeScript definitions.
 *
 * These mirror the `qorax_outreach_*` tables 1:1 (snake_case, matching the
 * Supabase schema) so they can be used directly with the Supabase client's
 * generic types, e.g. `supabase.from('qorax_outreach_leads').select()`.
 */

// -----------------------------------------------------------------------------
// Enums
// -----------------------------------------------------------------------------

export type OutreachLeadStatus =
  | 'new'
  | 'drafted'
  | 'sent'
  | 'replied'
  | 'converted'
  | 'rejected';

export const OUTREACH_LEAD_STATUSES: readonly OutreachLeadStatus[] = [
  'new',
  'drafted',
  'sent',
  'replied',
  'converted',
  'rejected',
] as const;

// -----------------------------------------------------------------------------
// Database row types
// -----------------------------------------------------------------------------

export interface OutreachKeyword {
  id: string;
  user_id: string | null;
  niche: string;
  location: string;
  search_query: string;
  is_active: boolean;
  last_run_at: string | null;
  last_run_result_count: number;
  total_leads_found: number;
  created_at: string;
  updated_at: string;
}

export type OutreachKeywordInsert = Pick<
  OutreachKeyword,
  'niche' | 'location' | 'search_query'
> &
  Partial<Pick<OutreachKeyword, 'user_id' | 'is_active'>>;

export interface OutreachLead {
  id: string;
  user_id: string | null;
  keyword_id: string | null;

  domain: string;
  source_url: string;

  company_name: string | null;
  title: string | null;
  meta_description: string | null;
  og_title: string | null;
  og_description: string | null;
  og_image_url: string | null;
  theme_color: string | null;
  logo_url: string | null;

  contact_email: string | null;
  phone: string | null;

  status: OutreachLeadStatus;
  pitch_text: string | null;
  notes: string | null;

  is_directory: boolean;
  is_social_media: boolean;
  is_existing_qorax_target: boolean;

  parsed_at: string | null;
  sent_at: string | null;
  replied_at: string | null;
  converted_at: string | null;

  created_at: string;
  updated_at: string;
}

export type OutreachLeadInsert = Pick<OutreachLead, 'domain' | 'source_url'> &
  Partial<
    Omit<OutreachLead, 'id' | 'domain' | 'source_url' | 'created_at' | 'updated_at'>
  >;

export type OutreachLeadUpdate = Partial<
  Omit<OutreachLead, 'id' | 'created_at' | 'updated_at'>
>;

export interface OutreachTemplate {
  id: string;
  user_id: string | null;
  name: string;
  subject: string;
  body: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export type OutreachTemplateInsert = Pick<OutreachTemplate, 'name' | 'subject' | 'body'> &
  Partial<Pick<OutreachTemplate, 'user_id' | 'is_default'>>;

// -----------------------------------------------------------------------------
// Template placeholder tokens
// -----------------------------------------------------------------------------

export interface TemplatePlaceholders {
  company_name: string;
  logo_url: string;
  phone: string;
  accent_color: string;
  demo_link: string;
  contact_email: string;
  sender_name: string;
}

// -----------------------------------------------------------------------------
// Parser engine (parse-lead endpoint)
// -----------------------------------------------------------------------------

export interface ParseLeadRequest {
  url: string;
  keyword_id?: string;
  persist?: boolean;
}

export interface ParsedLeadMetadata {
  domain: string;
  source_url: string;
  title: string | null;
  meta_description: string | null;
  og_title: string | null;
  og_description: string | null;
  og_image_url: string | null;
  theme_color: string | null;
  logo_url: string;
  contact_email: string | null;
  phone: string | null;
}

export interface ParseLeadResponse {
  success: boolean;
  lead?: OutreachLead;
  metadata?: ParsedLeadMetadata;
  error?: string;
}

// -----------------------------------------------------------------------------
// Google Custom Search JSON API (used by the discovery cron)
// -----------------------------------------------------------------------------

export interface GoogleSearchParams {
  query: string;
  cx: string;
  apiKey: string;
  start?: number;
  num?: number;
}

export interface GoogleSearchResultItem {
  title: string;
  link: string;
  displayLink: string;
  snippet?: string;
  pagemap?: {
    metatags?: Array<Record<string, string>>;
  };
}

export interface GoogleSearchResponse {
  kind: string;
  queries?: {
    request?: Array<{ totalResults: string; count: number; startIndex: number }>;
    nextPage?: Array<{ startIndex: number }>;
  };
  items?: GoogleSearchResultItem[];
  searchInformation?: {
    totalResults: string;
  };
  error?: {
    code: number;
    message: string;
  };
}

// -----------------------------------------------------------------------------
// Discovery cron config / filters
// -----------------------------------------------------------------------------

export interface OutreachDiscoveryFilters {
  blockedDomains: string[];
  existingQoraxDomains: Set<string>;
}

export interface OutreachDiscoveryRunResult {
  keywordId: string;
  query: string;
  totalFound: number;
  totalInserted: number;
  totalFiltered: number;
  errors: string[];
}
