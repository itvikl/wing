// Browser-side measurement: Meta Pixel events and campaign attribution.
// Every call is a no-op when the pixel isn't installed (no META_PIXEL_ID), so
// the site behaves the same with or without it.

import type { StatEvent } from './stats/events';

type Fbq = (...args: unknown[]) => void;

declare global {
  interface Window {
    fbq?: Fbq;
    dataLayer?: Record<string, unknown>[];
  }
}

/** A Meta standard event. `eventId` pairs it with the server's copy (Conversions API) so Meta counts it once. */
export function trackEvent(name: string, params?: Record<string, unknown>, eventId?: string) {
  if (typeof window === 'undefined') return;
  try {
    window.fbq?.('track', name, params ?? {}, eventId ? { eventID: eventId } : undefined);
    // Ready for a future Google Tag Manager container: it reads this queue.
    window.dataLayer?.push({ event: name, ...params, eventId });
  } catch {
    // Measurement must never break the page.
  }
}

/**
 * A custom (non-standard) event for the ad and tag tools: Meta's trackCustom
 * and the Tag Manager queue. Both are no-ops until they're installed.
 */
export function trackCustom(name: string, params?: Record<string, unknown>) {
  if (typeof window === 'undefined') return;
  try {
    window.fbq?.('trackCustom', name, params ?? {});
    window.dataLayer?.push({ event: name, ...params });
  } catch {
    // Measurement must never break the page.
  }
}

const reported = new Set<StatEvent>();

/**
 * Counts an event in the site's own Reports screen (admin), once per page load.
 * Automated browsers are left out of the live counts, so test runs and
 * crawlers that run scripts don't inflate them.
 */
export function reportStat(event: StatEvent) {
  if (typeof window === 'undefined' || reported.has(event)) return;
  reported.add(event);
  try {
    if (navigator.webdriver && process.env.NODE_ENV === 'production') return;
    const device = window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 'phone' : 'desktop';
    const body = JSON.stringify({ event, device });
    const sent = navigator.sendBeacon?.('/api/track', new Blob([body], { type: 'application/json' }));
    if (!sent) void fetch('/api/track', { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(() => {});
  } catch {
    // Measurement must never break the page.
  }
}

export function newEventId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/** How the visitor reached the site (the latest campaign click), sent with their lead. */
export type Attribution = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  utm_id?: string;
  /** Google Ads click IDs: gclid (web), gbraid / wbraid (iOS app / web-to-app). */
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  /** Read from Google's _gcl_aw cookie when the URL had no gclid. */
  gclidSource?: 'url' | 'cookie';
  fbclid?: string;
  /** Google Ads auto-tagging extras and ValueTrack parameters, when the ad's URL carries them. */
  gad_source?: string;
  gad_campaignid?: string;
  campaignid?: string;
  adgroupid?: string;
  keyword?: string;
  matchtype?: string;
  network?: string;
  device?: string;
  creative?: string;
  placement?: string;
  targetid?: string;
  landingUrl?: string;
  referrer?: string;
  firstSeen?: string;
};

const ATTRIBUTION_KEY = 'wings_attribution';
const ATTRIBUTION_DAYS = 90;

/** URL parameters kept, each under its own name. */
export const ATTRIBUTION_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'utm_id',
  'gclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'gad_source',
  'gad_campaignid',
  'campaignid',
  'adgroupid',
  'keyword',
  'matchtype',
  'network',
  'device',
  'creative',
  'placement',
  'targetid',
] as const;
type Param = (typeof ATTRIBUTION_PARAMS)[number];

/** Other spellings agencies use in ad URLs for the same values. */
const ALIASES: Record<string, Param> = {
  campaign_id: 'campaignid',
  adgroup_id: 'adgroupid',
  ad_group_id: 'adgroupid',
  utm_keyword: 'keyword',
};

/** Parameters that mark a visit as coming from a campaign (a new click replaces an older one). */
const CAMPAIGN_MARKERS: Param[] = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_id', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'gad_source', 'gad_campaignid', 'campaignid'];

/**
 * Remembers the campaign that brought the visitor (kept 90 days, in
 * localStorage and a first-party cookie), so a lead sent on a later visit, or
 * after the URL lost its ?utm_ tail on the way to /contact, still says which
 * ad it came from. A new campaign click replaces the record (last click wins);
 * a plain visit, or the next page of this one, keeps it.
 */
export function captureAttribution() {
  try {
    const url = new URL(window.location.href);
    const fromUrl: Attribution = {};
    url.searchParams.forEach((value, rawKey) => {
      const key = rawKey.toLowerCase();
      const name = (ATTRIBUTION_PARAMS as readonly string[]).includes(key) ? (key as Param) : ALIASES[key];
      if (name && value && !fromUrl[name]) (fromUrl as Record<string, string>)[name] = value.slice(0, 300);
    });
    if (fromUrl.gclid) fromUrl.gclidSource = 'url';
    const hasCampaign = CAMPAIGN_MARKERS.some((key) => fromUrl[key]);
    const stored = readStored();
    const fresh = !!stored && Date.now() - Date.parse(stored.firstSeen ?? '') < ATTRIBUTION_DAYS * 864e5;
    if (!hasCampaign && fresh) return;
    const record: Attribution = {
      ...fromUrl,
      landingUrl: window.location.href.slice(0, 1000),
      referrer: document.referrer.slice(0, 1000) || undefined,
      firstSeen: new Date().toISOString(),
    };
    store(record);
  } catch {
    // Private mode / blocked storage: the lead simply goes without it.
  }
}

function store(record: Attribution) {
  const json = JSON.stringify(record);
  try {
    localStorage.setItem(ATTRIBUTION_KEY, json);
  } catch {
    // Blocked storage: the cookie below may still hold it.
  }
  try {
    let value = encodeURIComponent(json);
    // Keep the cookie under the browser's ~4 KB limit: drop the long URLs first.
    if (value.length > 3500) value = encodeURIComponent(JSON.stringify({ ...record, referrer: undefined, landingUrl: record.landingUrl?.slice(0, 600) }));
    if (value.length <= 3800) {
      const secure = window.location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${ATTRIBUTION_KEY}=${value}; Max-Age=${ATTRIBUTION_DAYS * 86400}; Path=/; SameSite=Lax${secure}`;
    }
  } catch {
    // Cookies blocked: localStorage alone.
  }
}

function readCookie(name: string): string | undefined {
  const match = document.cookie.split('; ').find((part) => part.startsWith(`${name}=`));
  return match ? match.slice(name.length + 1) : undefined;
}

function readStored(): Attribution | null {
  try {
    const raw = localStorage.getItem(ATTRIBUTION_KEY);
    if (raw) return JSON.parse(raw) as Attribution;
  } catch {
    // Fall through to the cookie.
  }
  try {
    const cookie = readCookie(ATTRIBUTION_KEY);
    return cookie ? (JSON.parse(decodeURIComponent(cookie)) as Attribution) : null;
  } catch {
    return null;
  }
}

/**
 * Google's own click ID, from the _gcl_aw cookie its tag (via Tag Manager)
 * keeps for 90 days: "GCL.<timestamp>.<gclid>". Covers a visitor whose
 * landing URL we didn't see with the gclid, e.g. a record older than 90 days.
 */
function gclidFromCookie(): string | undefined {
  try {
    const value = readCookie('_gcl_aw');
    const gclid = value ? decodeURIComponent(value).split('.').slice(2).join('.') : '';
    return gclid ? gclid.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

export function getAttribution(): Attribution {
  const attribution = readStored() ?? {};
  if (!attribution.gclid && !attribution.gbraid && !attribution.wbraid) {
    const gclid = gclidFromCookie();
    if (gclid) return { ...attribution, gclid, gclidSource: 'cookie' };
  }
  return attribution;
}
