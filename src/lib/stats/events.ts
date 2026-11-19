/**
 * The site's own visit counts, shown in the admin's Reports screen. Shared by
 * the browser (which reports), the /api/track route (which counts) and the
 * Reports screen (which reads).
 *
 * Counts only, per day and device: no visitor ids, no cookies, nothing about
 * who the visitor is. Each event is sent at most once per page load, so
 * "stop_3: 40" means forty visits reached the third stop.
 */

/** The home page's journey, in order: each one is a step of the funnel. */
export const FUNNEL_EVENTS = ['view', 'stop_1', 'stop_2', 'stop_3', 'stop_4', 'end', 'projects_seen', 'lead'] as const;

/** Counted alongside the funnel, not steps of it. */
export const SIDE_EVENTS = ['skip', 'project_click', 'lead_other'] as const;

export const STAT_EVENTS = [...FUNNEL_EVENTS, ...SIDE_EVENTS] as const;
export type StatEvent = (typeof STAT_EVENTS)[number];

export const STAT_DEVICES = ['phone', 'desktop'] as const;
export type StatDevice = (typeof STAT_DEVICES)[number];

export function isStatEvent(value: unknown): value is StatEvent {
  return typeof value === 'string' && (STAT_EVENTS as readonly string[]).includes(value);
}

export function isStatDevice(value: unknown): value is StatDevice {
  return typeof value === 'string' && (STAT_DEVICES as readonly string[]).includes(value);
}

/** One Firestore doc per day (Israel time), so a range is a handful of reads. */
export const STATS_COLLECTION = process.env.NODE_ENV === 'production' ? 'stats' : 'stats-dev';

/** "2026-11-19" in Israel time: a visit at 1am in Jerusalem belongs to that day. */
export function statsDay(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
