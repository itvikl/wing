'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { mountScrollWorld } from '@/lib/scrollWorld';
import { SECTION_VH, CONN_VH, computeTrackVh, BOULEVARD_ZOOM, STATION_REST_S, STATION_STILLS, FLIGHT_SECONDS, STEP_PLAYBACK_RATE, ENTRY_CALM_FROM_S, flightVh } from '@/lib/seeWingsTiming';
import { SeeWingsCues } from './SeeWingsCues';
import { SeeWingsSplash } from './SeeWingsSplash';
import { SeeWingsSkip } from './SeeWingsSkip';
import { reportStat, trackCustom } from '@/lib/tracking';
import type { Locale } from '@/i18n/request';
import type { TextSizes } from '@/lib/content/schema';

export type SeeWingsSection = {
  id: string;
  label: string;
  eyebrow: string;
  title: string;
  body: string;
  tags: string[];
};

/** The opening screen's copy: Hero's eyebrow and headline, and their text sizes. */
export type SeeWingsOpening = { eyebrow: string; title: string; sizes?: TextSizes };

type Cue = { eyebrow: string; title: string; body?: string; extra?: { label: string; value: string }[]; sizes?: TextSizes };
type NavLink = { id: string; label: string; size?: number };
export type SeeWingsMedia = {
  sections: { id: string; still: string; clip: string; stillMobile?: string; clipMobile?: string }[];
  connectors: (string | null)[];
};

// Contact included: the topbar's Contact link and its "Contact Us" button open
// the contact page directly instead of flying the whole film to the form.
const ROUTED_IDS = new Set(['about', 'projects', 'why-us', 'team', 'faq', 'contact']);

// The flight clip played backwards, frame for frame (ffmpeg -vf reverse, same
// frame count, size and keyframe spacing as the forward clip). Re-make these
// whenever main.mp4 / main.mobile.mp4 change.
const REVERSED: Record<string, string> = {
  '/scroll-world/vid/main.mp4': '/scroll-world/vid/main.rev.mp4',
  '/scroll-world/vid/main.mobile.mp4': '/scroll-world/vid/main.mobile.rev.mp4',
};

const GOLD = '#B58238';
const GOLD_LIGHT = '#FFBC7D';

// Mirrors the inline style set on the container div below. scrollWorld.js's
// injected CSS reads `--sw-bg` on html/body too (so the portal hand-off's
// fade-out reveals the right color instead of a bare page background), but
// custom properties only inherit downward — html/body are ANCESTORS of the
// container, so they never see a value set only there and fall back to the
// stylesheet's hardcoded cream default, flashing white mid-transition. These
// are applied straight to documentElement in the effect below to fix that.
const SW_THEME_VARS: Record<string, string> = {
  '--sw-bg': '#05201A',
  '--sw-ink': '#F7F6F3',
  '--sw-ink-soft': 'rgba(247,246,243,0.68)',
  '--sw-accent': GOLD,
};

export function SeeWingsExperience({
  locale,
  sections,
  cues,
  navLinks,
  ctaPrimary,
  ctaPrimarySize,
  brandCta,
  brandCtaSize,
  media,
  opening,
  seamlessHandoff = false,
  persistentTopbar = false,
  phone,
  email,
  skipLabel,
  stats = false,
}: {
  locale: Locale;
  sections: SeeWingsSection[];
  cues: Cue[];
  navLinks: NavLink[];
  ctaPrimary: string;
  ctaPrimarySize?: number;
  brandCta: string;
  brandCtaSize?: number;
  media: SeeWingsMedia;
  /**
   * The admin's Hero section ("the first banner shown on entering the site").
   * The splash used to read the flythrough's own scene copy instead, so Hero
   * edits only reached cue 0 — a caption that appears after scrolling — and
   * the opening headline never changed. Falls back to the scene copy when
   * Hero is left empty.
   */
  opening?: SeeWingsOpening;
  /**
   * The page parks the clip's own last frame under the stage (the home
   * page's glass LeadForm), so the hand-off dissolves in place instead of
   * zooming: the zoom would push the picture away from its own copy.
   */
  seamlessHandoff?: boolean;
  /**
   * The flight's topbar (and the flying logo in its corner) stays on after
   * the hand-off as the page's only nav, so the bar never swaps for the
   * site's solid Header. For pages that render no Header of their own.
   */
  persistentTopbar?: boolean;
  /** The office number for the topbar's phone pill (admin Footer section); none hides it. */
  phone?: { href: string; label: string; aria: string };
  /** The office email for the topbar (admin Footer section); none hides it. */
  email?: { href: string; label: string; aria: string };
  /**
   * The skip button's words. Only on a page with projects below the flight;
   * none hides the button.
   */
  skipLabel?: string;
  /** Count this page's visits, stops and hand-off in the admin's Reports screen. */
  stats?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const trackVh = computeTrackVh(sections.length, media.connectors);
  const openingStill =
    media.sections.find((m) => m.id === sections[0]?.id)?.still || `/scroll-world/img/${sections[0]?.id}.webp`;
  // Server-rendered copy of the opening frame, up until the engine's own
  // poster has decoded. The engine only exists after hydration, so without
  // this the first paint had no picture at all, and the image only started
  // downloading once the JS bundle had run.
  const [ssrPoster, setSsrPoster] = useState(true);

  useEffect(() => {
    if (!ref.current) return;
    // Every visit opens on the alley. The browser otherwise restores the last
    // scroll position on reload, which lands mid-flight or on the lead form
    // and then gets yanked back once the first-frame gate shuts scroll.
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    if (!window.location.hash) window.scrollTo(0, 0);
    // Idempotent remount guard: mountScrollWorld has no teardown and unconditionally
    // appends its DOM, so React 18 StrictMode's dev-mode double-invoke (and any
    // Fast Refresh re-run) would otherwise stack a second copy on top of the first.
    ref.current.innerHTML = '';
    document.getElementById('sw-css')?.remove();
    const root = document.documentElement;
    Object.entries(SW_THEME_VARS).forEach(([k, v]) => root.style.setProperty(k, v));
    const homeHref = locale === 'en' ? '/' : `/${locale}`;
    const routedHref = (id: string) => (locale === 'en' ? `/${id}` : `/${locale}/${id}`);

    // Mirrors LanguageSwitcher's own logic (always locale-prefixed) — this
    // custom-DOM topbar has no
    // access to that React component, so the EN/HE toggle is rebuilt here.
    const pathWithoutLocale = pathname.replace(/^\/(en|he)/, '');
    const targetLocale = locale === 'en' ? 'he' : 'en';
    const langHref = `/${targetLocale}${pathWithoutLocale}`;

    // Phones and tablets fly stop to stop like the desktop: every swipe
    // carries the camera to the next stop, so each caption lands readable on
    // a sharp frame instead of wherever a flick's momentum ran out, and the
    // 11-screen flight doesn't take dozens of swipes. They scrubbed freely
    // for a while because the old stepping swallowed swipes made mid-flight
    // ('lock'), which read as swipes doing nothing; on touch a swipe
    // mid-flight now speeds the camera on (or back) instead ('boost'),
    // capped at 2x — chosen on a real phone against the free scrub.
    const touch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    const params = new URLSearchParams(window.location.search);

    const engine = mountScrollWorld(ref.current, {
      // brand omitted on purpose — SeeWingsSplash's flying logo lands exactly
      // where the topbar mark would sit and takes over that role instead.
      cta: { label: brandCta, href: routedHref('contact'), size: brandCtaSize },
      // "EN | עב" in that order on both sites; the current one isn't a link.
      lang: {
        items: [
          { text: 'EN', lang: 'en', href: locale === 'en' ? undefined : langHref, aria: locale === 'en' ? undefined : 'English' },
          { text: 'עב', lang: 'he', href: locale === 'he' ? undefined : langHref, aria: locale === 'he' ? undefined : 'עברית' },
        ],
      },
      phone,
      email,
      keepTopbar: persistentTopbar,
      hint: locale === 'he' ? 'גללו כדי להמריא' : 'scroll to take flight',
      loadingHint: locale === 'he' ? 'טוען את החוויה' : 'loading the experience',
      menuLabel: locale === 'he' ? 'תפריט' : 'Menu',
      navLinks: navLinks.map((n) => ({
        label: n.label,
        href: ROUTED_IDS.has(n.id) ? routedHref(n.id) : `${homeHref}#${n.id}`,
        size: n.size,
      })),
      atmosphere: true,
      // Whole-file download, not streaming: compared side by side on real
      // phones (the old ?nostream switch), streaming stalled whenever a swipe
      // ran ahead of the ranges fetched so far and then jumped forward, while
      // a clip already in memory scrubs smoothly. The cost is a longer wait
      // before scroll opens (8.7MB phone clip, 18.6MB desktop).
      stream: false,
      diveScroll: SECTION_VH,
      connScroll: CONN_VH,
      crossfade: 0.14,
      // Fractions of the total track (not seconds — the engine is agnostic to
      // seconds-per-track, see scrollWorld.js's idle-snap comment). Valid only
      // because there's a single continuous section with no connectors today,
      // so "fraction of this clip" and "fraction of the whole track" are the
      // same number; re-derive if a second scene/connector ever returns.
      restBeats: STATION_REST_S.map((s) => s / FLIGHT_SECONDS),
      // Each wheel burst / swipe / arrow key flies to the next rest beat
      // instead of scrubbing freely (see scrollWorld.js's step-scroll).
      stepScroll: true,
      // Seconds a step takes to cross the whole track — the same
      // single-section assumption as restBeats above.
      stepTrackSeconds: FLIGHT_SECONDS / STEP_PLAYBACK_RATE,
      // Steps back run faster (footage the reader has just seen), at exactly
      // one clip frame per screen refresh: 1.25x on a 60Hz phone, 2.5x at
      // 120Hz. A flat 2x showed 1.6 frames per refresh on a 60Hz Android,
      // and the uneven 1-2-1-2 read as the picture jumping. ?back=2 (any
      // number) forces a fixed speed to compare.
      stepBackSpeed: Number(params.get('back')) > 0 ? Number(params.get('back')) : 'frame',
      // ?debug=1: a panel with each step's numbers, to read off a real phone.
      debug: params.get('debug') === '1',
      // Touch always boosts (see above). On desktop it's still a trial
      // switch: ?flow=boost lets a gesture mid-flight speed the camera on to
      // a further stop (or turn it back) instead of being ignored, so both
      // behaviours can be compared side by side.
      stepInterrupt: touch || params.get('flow') === 'boost' ? 'boost' : 'lock',
      stepBoostMax: touch ? 2 : 4,
      // The entry into the apartment is never rushed by a boost.
      stepCalmFrom: ENTRY_CALM_FROM_S / FLIGHT_SECONDS,
      // Native per-section copy/cta is intentionally omitted — the chapter
      // headlines are rendered by SeeWingsCues instead, driven by the same
      // total scroll range (trackVh).
      // Each step plays the clip as video instead of seeking it frame by
      // frame, and steps back play a reversed copy (see scrollWorld.js's
      // played steps): seeking 48 times a second is what phones couldn't keep
      // up with. ?flow=scrub brings back the scrubbed steps to compare.
      playSteps: params.get('flow') !== 'scrub',
      sections: sections.map((s, i) => {
        const sceneMedia = media.sections.find((m) => m.id === s.id);
        const clip = sceneMedia?.clip || `/scroll-world/vid/${s.id}.mp4`;
        return {
          id: s.id,
          label: s.label,
          still: sceneMedia?.still || `/scroll-world/img/${s.id}.webp`,
          clip,
          stillMobile: sceneMedia?.stillMobile,
          clipMobile: sceneMedia?.clipMobile,
          // Reversed copies exist only for the bundled clips. A clip swapped in
          // from the admin has none, so its steps back stay scrubbed.
          clipRev: REVERSED[clip],
          clipRevMobile: sceneMedia?.clipMobile ? REVERSED[sceneMedia.clipMobile] : undefined,
          accent: i === sections.length - 1 ? GOLD_LIGHT : GOLD,
          scroll: SECTION_VH,
          // Only the single current flight scene has a boulevard to crop; a
          // future second scene wouldn't automatically inherit this window.
          zoomBeats: i === 0 ? [BOULEVARD_ZOOM] : undefined,
          // Only for the bundled clip: the still is that clip's own frame, so
          // over a clip swapped in from the admin it would be another picture.
          restStills: i === 0 && (sceneMedia?.clip || `/scroll-world/vid/${s.id}.mp4`) === '/scroll-world/vid/main.mp4' ? STATION_STILLS : undefined,
          // Linear on purpose. linger (was 0.55) eases scroll→time so the
          // camera settles mid-scene, which suited three short dives with one
          // caption each. With one 15s flight and six captions, mid-scene is
          // the climb up the facade: the clip dropped to ~45% speed there and
          // read as stuck while you kept scrolling, and the caption windows
          // (cut in clip seconds, see CUE_BEATS_S) drifted off the picture.
          linger: 0,
        };
      }),
      connectors: media.connectors,
      // main.mp4 / main.mobile.mp4 are motion-interpolated to 48fps (the 24fps
      // render held each picture for 2-3 screen refreshes and read as judder).
      // Seeks are quantised to this rate; a 24fps clip uploaded in the admin
      // still plays correctly, just with two seeks per picture.
      fps: 48,
    });
    // A link to #contact (the last caption's button, the skip link) flies to
    // the end of the flight on a page whose lead
    // form sits beneath it: a plain hash jump can't reach the form while
    // PortalReveal keeps it pinned behind the stage. Pages without the form
    // (/see-wings) still navigate home as before.
    const onContactClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a');
      if (!link || link.hash !== '#contact' || link.pathname !== window.location.pathname) return;
      if (!document.getElementById('contact')) return;
      if (engine.flyToEnd?.()) e.preventDefault();
    };
    document.addEventListener('click', onContactClick, true);

    // How far visits get, for the admin's Reports screen (lib/stats/events):
    // each stop once per page load, and the end when the hand-off plays. A
    // skip cuts through every stop in one go, so it counts as a skip only.
    let reachedStop = 0;
    let skipped = false;
    const STOP_STATS = ['stop_1', 'stop_2', 'stop_3', 'stop_4'] as const;
    // Checked 4 times a second, not on every scroll event: during a step the
    // scroll moves every display frame, and a per-frame check here was the
    // page's second-biggest main-thread cost on a phone (it forced a layout).
    let statsTimer: ReturnType<typeof setTimeout> | null = null;
    const onStatsScroll = () => {
      if (skipped || statsTimer) return;
      statsTimer = setTimeout(() => { statsTimer = null; checkStats(); }, 250);
    };
    const checkStats = () => {
      if (skipped) return;
      const t = (window.scrollY / (trackVh * flightVh())) * FLIGHT_SECONDS;
      for (let i = reachedStop + 1; i < STATION_REST_S.length && i <= STOP_STATS.length; i++) {
        if (t < STATION_REST_S[i] - 0.1) break;
        reachedStop = i;
        reportStat(STOP_STATS[i - 1]);
        trackCustom('flight_stop', { stop: i });
      }
    };
    const onStatsEnd = () => {
      if (skipped) return;
      reportStat('end');
      trackCustom('flight_end');
    };
    if (stats) {
      reportStat('view');
      window.addEventListener('scroll', onStatsScroll, { passive: true });
      window.addEventListener('sw:portal', onStatsEnd);
    }

    // The skip button (and any link to #projects on this page): no flight,
    // straight to the projects below the lead form. The engine cuts to the
    // end and plays its hand-off; then the page glides down to the projects.
    const onProjectsClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a');
      if (!link || link.hash !== '#projects' || link.pathname !== window.location.pathname) return;
      const target = document.getElementById('projects');
      if (!target) return;
      // Set first: the hand-off's own sw:portal fires inside skipToEnd, and
      // must not count the skip as having reached the end.
      const wasSkipped = skipped;
      skipped = true;
      const done = engine.skipToEnd?.();
      if (!done) {
        skipped = wasSkipped;
        return;
      }
      e.preventDefault();
      if (stats) reportStat('skip');
      trackCustom('flight_skip', { from_stop: reachedStop });
      done.then(() => {
        const lenis = (window as Window & { __lenis?: { scrollTo(t: Element, o?: object): void } }).__lenis;
        if (lenis) lenis.scrollTo(target, { duration: 1.1, easing: (t: number) => 1 - Math.pow(1 - t, 3), force: true });
        else target.scrollIntoView({ behavior: 'smooth' });
      });
    };
    document.addEventListener('click', onProjectsClick, true);
    let cancelled = false;
    Promise.resolve(engine.firstPainted).then(() => { if (!cancelled) setSsrPoster(false); });
    // Without this, a remount (StrictMode's dev double-invoke, or any future
    // client-side nav between the two routes that render this component)
    // left the previous instance's scroll/resize listeners, rAF loop, and
    // video Blob URLs running forever against DOM the next mount had already
    // wiped via the innerHTML reset above.
    return () => {
      cancelled = true;
      document.removeEventListener('click', onContactClick, true);
      document.removeEventListener('click', onProjectsClick, true);
      window.removeEventListener('scroll', onStatsScroll);
      if (statsTimer) clearTimeout(statsTimer);
      window.removeEventListener('sw:portal', onStatsEnd);
      engine.dispose();
      Object.keys(SW_THEME_VARS).forEach((k) => root.style.removeProperty(k));
    };
  }, [locale, sections, navLinks, brandCta, brandCtaSize, media, pathname, persistentTopbar, phone, email, stats, trackVh]);

  const homeHref = locale === 'en' ? '/' : `/${locale}`;

  return (
    <>
      <div
        ref={ref}
        style={
          {
            ...SW_THEME_VARS,
            '--sw-font-display': 'var(--font-display)',
            '--sw-font-body': 'var(--font-sans)',
            ...(seamlessHandoff ? { '--sw-handoff-scale': '1' } : {}),
          } as React.CSSProperties
        }
      />
      {/* Same box and framing as the engine's .sw-scene__still (object-position
          per breakpoint included), one layer above its stage, so handing over
          to it doesn't move a pixel. Faded rather than unmounted, so even a
          sub-pixel difference between the two decodes dissolves instead of
          snapping. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- must match the engine's plain <img> exactly */}
      <img
        src={openingStill}
        alt=""
        aria-hidden
        fetchPriority="high"
        className="pointer-events-none fixed inset-0 z-[11] h-full w-full object-cover transition-opacity duration-700 ease-out [object-position:center_42%] max-[860px]:[object-position:center_46%] max-[860px]:portrait:[object-position:center_44%]"
        style={{ opacity: ssrPoster ? 1 : 0 }}
      />
      <SeeWingsSplash
        eyebrow={opening?.title ? opening.eyebrow : sections[0].eyebrow}
        title={opening?.title || sections[0].title}
        homeHref={homeHref}
        trackVh={trackVh}
        persist={persistentTopbar}
        sizes={opening?.title ? opening.sizes : undefined}
      />
      <SeeWingsCues cues={cues} trackVh={trackVh} ctaLabel={ctaPrimary} ctaHref={`${homeHref}#contact`} ctaSize={ctaPrimarySize} />
      {skipLabel && <SeeWingsSkip label={skipLabel} href={`${homeHref}#projects`} trackVh={trackVh} />}
    </>
  );
}
