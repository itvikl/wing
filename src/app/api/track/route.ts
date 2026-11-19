import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { isStatDevice, isStatEvent, STATS_COLLECTION, statsDay } from '@/lib/stats/events';

/**
 * Counts one visit event for the admin's Reports screen (see lib/stats/events).
 * Sent by navigator.sendBeacon, so the answer is never read; it's 204 either
 * way and a bad request is simply not counted.
 *
 * Only from this site's own pages (Origin or Referer on the same host): the
 * counts are a convenience for the team, not a guarded ledger, but a form on
 * another site shouldn't be able to post into them.
 */
export async function POST(request: Request) {
  try {
    const host = request.headers.get('host');
    const from = request.headers.get('origin') || request.headers.get('referer') || '';
    if (!host || !from || new URL(from).host !== host) return new Response(null, { status: 204 });

    const body = (await request.json().catch(() => null)) as { event?: unknown; device?: unknown } | null;
    if (!body || !isStatEvent(body.event) || !isStatDevice(body.device)) return new Response(null, { status: 204 });

    await adminDb
      .collection(STATS_COLLECTION)
      .doc(statsDay())
      .set({ [body.device]: { [body.event]: FieldValue.increment(1) } }, { merge: true });
  } catch (error) {
    console.error('Stats count failed', error);
  }
  return new Response(null, { status: 204 });
}
