/**
 * Qorax :: Outreach — mailto: link + pitch template utilities.
 *
 * Used by the dashboard's [Open in Gmail] / [Copy Pitch] actions.
 */

import type { OutreachLead, OutreachTemplate, TemplatePlaceholders } from '@/src/types/outreach';

// -----------------------------------------------------------------------------
// Template rendering
// -----------------------------------------------------------------------------

export function renderTemplate(
  template: string,
  placeholders: Partial<TemplatePlaceholders>
): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, token: string) => {
    const key = token as keyof TemplatePlaceholders;
    const value = placeholders[key];
    return value !== undefined && value !== null && value !== '' ? String(value) : match;
  });
}

export interface BuildPlaceholdersOptions {
  lead: OutreachLead;
  demoLink: string;
  senderName?: string;
}

export function buildPlaceholders({
  lead,
  demoLink,
  senderName,
}: BuildPlaceholdersOptions): TemplatePlaceholders {
  return {
    company_name: lead.company_name ?? lead.domain,
    logo_url: lead.logo_url ?? '',
    phone: lead.phone ?? '',
    accent_color: lead.theme_color ?? '#6366f1',
    demo_link: demoLink,
    contact_email: lead.contact_email ?? '',
    sender_name: senderName ?? 'Qorax Team',
  };
}

// -----------------------------------------------------------------------------
// mailto: URL builder
// -----------------------------------------------------------------------------

export interface BuildMailtoOptions {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
}

export function buildMailtoUrl({ to, subject, body, cc, bcc }: BuildMailtoOptions): string {
  const params = new URLSearchParams();
  params.set('subject', subject);
  params.set('body', body);
  if (cc) params.set('cc', cc);
  if (bcc) params.set('bcc', bcc);

  const query = params.toString().replace(/\+/g, '%20');

  return `mailto:${encodeURIComponent(to)}?${query}`;
}

export function buildLeadMailto(
  lead: OutreachLead,
  template: OutreachTemplate,
  demoLink: string,
  senderName?: string
): string {
  const placeholders = buildPlaceholders({ lead, demoLink, senderName });

  const subject = renderTemplate(template.subject, placeholders);
  const body = renderTemplate(template.body, placeholders);

  if (!lead.contact_email) {
    return buildMailtoUrl({ to: '', subject, body });
  }

  return buildMailtoUrl({ to: lead.contact_email, subject, body });
}

export function renderPitchText(
  lead: OutreachLead,
  template: OutreachTemplate,
  demoLink: string,
  senderName?: string
): string {
  const placeholders = buildPlaceholders({ lead, demoLink, senderName });
  return renderTemplate(template.body, placeholders);
}

export function buildDemoLink(baseUrl: string, leadId: string): string {
  const url = new URL('/outreach/preview', baseUrl);
  url.searchParams.set('lead_id', leadId);
  return url.toString();
}
