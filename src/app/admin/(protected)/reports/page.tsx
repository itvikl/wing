import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FieldPath } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { requireAdmin } from '@/lib/auth/session';
import { canViewReports } from '@/lib/auth/roles';
import { FUNNEL_EVENTS, STATS_COLLECTION, statsDay, type StatDevice, type StatEvent } from '@/lib/stats/events';

export const dynamic = 'force-dynamic';

const RANGES = [7, 30, 90] as const;
const DEVICES = [
  { key: 'all', label: 'הכול' },
  { key: 'phone', label: 'טלפון' },
  { key: 'desktop', label: 'מחשב' },
] as const;
type DeviceKey = (typeof DEVICES)[number]['key'];

/** Each funnel step as the team knows it: where on the home page it happens. */
const STEP_LABELS: Record<(typeof FUNNEL_EVENTS)[number], { title: string; hint: string }> = {
  view: { title: 'נכנסו לדף הראשי', hint: 'כל טעינה של הדף הראשי' },
  stop_1: { title: 'עצירה 1: השדרה', hint: 'המגדל בקצה השדרה' },
  stop_2: { title: 'עצירה 2: המגדל', hint: 'הבניין ושלט WINGS' },
  stop_3: { title: 'עצירה 3: הגג והבריכה', hint: 'מבט מלמעלה על הבריכה' },
  stop_4: { title: 'עצירה 4: הפנטהאוז', hint: 'הסלון, סוף הטיסה' },
  end: { title: 'הגיעו לטופס', hint: 'הטופס שבסוף הטיסה נפתח' },
  projects_seen: { title: 'ראו את הפרויקטים', hint: 'גללו עד רצועת הפרויקטים' },
  lead: { title: 'שלחו פנייה', hint: 'מהטופס שבדף הראשי' },
};

type Counts = Partial<Record<StatEvent, number>>;

function sumInto(total: Counts, part: unknown) {
  if (!part || typeof part !== 'object') return;
  for (const [key, value] of Object.entries(part)) {
    if (typeof value === 'number') total[key as StatEvent] = (total[key as StatEvent] ?? 0) + value;
  }
}

async function readStats(days: number, device: DeviceKey) {
  const start = new Date(Date.now() - (days - 1) * 864e5);
  const snap = await adminDb.collection(STATS_COLLECTION).where(FieldPath.documentId(), '>=', statsDay(start)).get();
  const total: Counts = {};
  const daily: { day: string; counts: Counts }[] = [];
  for (const doc of snap.docs) {
    const data = doc.data() as Partial<Record<StatDevice, Counts>>;
    const counts: Counts = {};
    if (device === 'all' || device === 'phone') sumInto(counts, data.phone);
    if (device === 'all' || device === 'desktop') sumInto(counts, data.desktop);
    sumInto(total, counts);
    daily.push({ day: doc.id, counts });
  }
  daily.sort((a, b) => b.day.localeCompare(a.day));
  return { total, daily };
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
const dayLabel = (day: string) => {
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y.slice(2)}`;
};

export default async function ReportsPage({ searchParams }: { searchParams: { days?: string; device?: string } }) {
  const session = await requireAdmin();
  if (!canViewReports(session)) redirect('/admin?denied=1');

  const days = RANGES.find((r) => String(r) === searchParams.days) ?? 30;
  const device: DeviceKey = DEVICES.find((d) => d.key === searchParams.device)?.key ?? 'all';
  const { total, daily } = await readStats(days, device);
  const views = total.view ?? 0;
  const href = (patch: { days?: number; device?: DeviceKey }) => {
    const q = new URLSearchParams({ days: String(patch.days ?? days), device: patch.device ?? device });
    return `/admin/reports?${q}`;
  };

  return (
    <div className="max-w-5xl">
      <h1 className="text-2xl font-semibold text-primary-dark md:text-[28px]">דוחות</h1>
      <p className="mt-1.5 max-w-2xl text-[15px] leading-relaxed text-neutral-muted">
        כמה מבקרים הגיעו לכל שלב בדף הראשי: מהכניסה, דרך עצירות הטיסה, ועד הטופס והפרויקטים. כל ביקור נספר פעם אחת בכל שלב. המספרים אנונימיים, בלי פרטים על המבקרים.
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Pills items={RANGES.map((r) => ({ key: String(r), label: `${r} ימים`, href: href({ days: r }) }))} active={String(days)} />
        <Pills items={DEVICES.map((d) => ({ key: d.key, label: d.label, href: href({ device: d.key }) }))} active={device} />
      </div>

      {views === 0 ? (
        <p className="mt-10 rounded-2xl border border-neutral-200 bg-white p-6 text-[15px] text-neutral-muted">
          עדיין אין ביקורים בטווח הזה. הספירה מתחילה מהרגע שהגרסה עם הדוחות עלתה לאתר.
        </p>
      ) : (
        <>
          <section className="mt-8 rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm md:p-7">
            <h2 className="text-lg font-semibold text-primary-dark">המסע בדף הראשי</h2>
            <ol className="mt-5 flex flex-col gap-4">
              {FUNNEL_EVENTS.map((event, index) => {
                const count = total[event] ?? 0;
                const prev = index > 0 ? total[FUNNEL_EVENTS[index - 1]] ?? 0 : null;
                const lost = prev && prev > count ? pct(prev - count, prev) : 0;
                return (
                  <li key={event}>
                    <div className="flex items-baseline justify-between gap-4">
                      <span className="text-[15px] font-medium text-primary-dark">
                        {STEP_LABELS[event].title}
                        <span className="ms-2 text-xs font-normal text-neutral-muted">{STEP_LABELS[event].hint}</span>
                      </span>
                      <span className="shrink-0 text-[15px] tabular-nums text-primary-dark">
                        {count.toLocaleString('he-IL')}
                        <span className="ms-2 text-xs text-neutral-muted">{pct(count, views)}%</span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-neutral-100">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, pct(count, views))}%` }} />
                    </div>
                    {lost > 0 && <p className="mt-1 text-xs text-neutral-muted">{lost}% מהשלב הקודם לא הגיעו לכאן</p>}
                  </li>
                );
              })}
            </ol>
          </section>

          <section className="mt-6 grid gap-4 sm:grid-cols-3">
            <Stat label="דילגו על הסרטון" value={total.skip ?? 0} note={`${pct(total.skip ?? 0, views)}% מהנכנסים`} />
            <Stat label="לחצו על פרויקט" value={total.project_click ?? 0} note="מתוך רצועת הפרויקטים בדף הראשי" />
            <Stat label="פניות מעמודים אחרים" value={total.lead_other ?? 0} note="צור קשר ועמודי הפרויקטים" />
          </section>

          <section className="mt-6 overflow-x-auto rounded-2xl border border-neutral-200 bg-white shadow-sm">
            <table className="w-full min-w-[32rem] text-sm">
              <thead>
                <tr className="border-b border-neutral-200 text-start text-xs text-neutral-muted">
                  <th className="px-5 py-3 text-start font-medium">יום</th>
                  <th className="px-5 py-3 text-start font-medium">נכנסו</th>
                  <th className="px-5 py-3 text-start font-medium">הגיעו לטופס</th>
                  <th className="px-5 py-3 text-start font-medium">דילגו</th>
                  <th className="px-5 py-3 text-start font-medium">פניות</th>
                </tr>
              </thead>
              <tbody>
                {daily.map(({ day, counts }) => (
                  <tr key={day} className="border-b border-neutral-100 last:border-0">
                    <td className="px-5 py-2.5 tabular-nums text-primary-dark">{dayLabel(day)}</td>
                    <td className="px-5 py-2.5 tabular-nums">{counts.view ?? 0}</td>
                    <td className="px-5 py-2.5 tabular-nums">{counts.end ?? 0}</td>
                    <td className="px-5 py-2.5 tabular-nums">{counts.skip ?? 0}</td>
                    <td className="px-5 py-2.5 tabular-nums">{(counts.lead ?? 0) + (counts.lead_other ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}

function Pills({ items, active }: { items: { key: string; label: string; href: string }[]; active: string }) {
  return (
    <div className="inline-flex rounded-full border border-neutral-200 bg-white p-1">
      {items.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          aria-current={item.key === active ? 'true' : undefined}
          className={`rounded-full px-4 py-1.5 text-sm transition-colors ${
            item.key === active ? 'bg-primary-dark text-neutral-100' : 'text-primary-dark hover:bg-neutral-100'
          }`}
        >
          {item.label}
        </Link>
      ))}
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <div className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm">
      <div className="text-sm text-neutral-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-primary-dark">{value.toLocaleString('he-IL')}</div>
      <div className="mt-1 text-xs text-neutral-muted">{note}</div>
    </div>
  );
}
