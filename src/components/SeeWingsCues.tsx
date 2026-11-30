'use client';

import { motion, useMotionValueEvent, useTransform } from 'framer-motion';
import { windowScrollY } from '@/lib/windowScroll';
import { useState } from 'react';
import { CUE_BEATS_S, FLIGHT_SECONDS, flightVh } from '@/lib/seeWingsTiming';
import { Sized, sizeStyle } from '@/lib/textSize';
import type { TextSizes } from '@/lib/content/schema';

type Cue = { eyebrow: string; title: string; body?: string; extra?: { label: string; value: string }[]; sizes?: TextSizes };

const FADE = 0.22;
// Mirrors SeeWingsSplash's own text fade-out window (0.15 * one viewport height).
// Without this offset cue[0]'s fade-in starts at the same instant the splash
// starts fading out, and the two captions render on top of each other
// mid-scroll, most visible on short mobile viewports where their vertical
// positions sit close together. (cue[0] can also echo the splash's copy
// outright; see getLocaleText's cues[0] fallback in content/store.ts.)
const SPLASH_CLEAR_VH = 0.15;

function smooth(x: number) {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
}

// Track fraction where cue `index` begins: on the clip's own beats when the
// cue count matches them, otherwise the old equal slices.
function cueEdge(index: number, count: number) {
  if (CUE_BEATS_S.length === count + 1) return CUE_BEATS_S[index] / FLIGHT_SECONDS;
  return index / count;
}

function cueOpacity(progress: number, index: number, count: number, trackVh: number) {
  const start = index === 0 ? SPLASH_CLEAR_VH / trackVh : cueEdge(index, count);
  const end = cueEdge(index + 1, count);
  const local = Math.min(1, Math.max(0, (progress - start) / (end - start)));
  if (local < FADE) return smooth(local / FADE);
  // The last cue carries the CTA and has to still be there when the flight
  // lands — fading it out on the way to 1 left the final scene captionless
  // right before the portal hand-off, which hides it anyway (portalDone).
  if (index < count - 1 && local > 1 - FADE) return smooth((1 - local) / FADE);
  return 1;
}

/**
 * The single flythrough video has no natural chapter breaks, so its
 * scroll range is split into N windows cut on the clip's beats (see
 * CUE_BEATS_S) — one per landing-page section — each fading its own
 * eyebrow/title in and out in turn.
 */
export function SeeWingsCues({
  cues,
  trackVh,
  ctaLabel,
  ctaHref,
  ctaSize,
}: {
  cues: Cue[];
  trackVh: number;
  ctaLabel: string;
  ctaHref: string;
  ctaSize?: number;
}) {
  // One shared scroll value: no page measuring per frame (see windowScroll).
  const scrollY = windowScrollY();
  const progress = useTransform(scrollY, (y) => Math.min(1, Math.max(0, y / (trackVh * flightVh()))));
  const [active, setActive] = useState(0);
  // This component is scroll-position-driven, entirely separate from the
  // vanilla scroll-world engine's own `.sw-done` hand-off — so without this,
  // whatever cue happened to be visible when the portal lock froze scroll
  // just stayed on screen (independent of the stage's own zoom+dissolve),
  // overlapping the real page underneath. `progress` reaches 1 at exactly
  // the same scroll position the engine's own `isDoneNow` flips at, so
  // driving this off `progress` (instead of the engine's one-shot 'sw:portal'
  // event) keeps it in sync in BOTH directions — scrolling back up past that
  // point un-hides the cues again, which the one-shot event never could.
  const [portalDone, setPortalDone] = useState(false);

  useMotionValueEvent(progress, 'change', (p) => {
    let idx = 0;
    while (idx < cues.length - 1 && p >= cueEdge(idx + 1, cues.length)) idx++;
    setActive(idx);
    setPortalDone(p >= 0.999);
  });

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-1/2 z-[25] -translate-y-1/2 px-[clamp(18px,5vw,64px)]"
      style={portalDone ? { opacity: 0, transition: 'opacity .5s ease-in', pointerEvents: 'none' } : undefined}
    >
      <div className="relative max-w-[560px]">
        {cues.map((cue, i) => (
          <CueBlock
            key={cue.title}
            cue={cue}
            progress={progress}
            index={i}
            count={cues.length}
            trackVh={trackVh}
            isLast={i === cues.length - 1}
            active={active === i && !portalDone}
            ctaLabel={ctaLabel}
            ctaHref={ctaHref}
            ctaSize={ctaSize}
          />
        ))}
      </div>
    </div>
  );
}

function CueBlock({
  cue,
  progress,
  index,
  count,
  trackVh,
  isLast,
  active,
  ctaLabel,
  ctaHref,
  ctaSize,
}: {
  cue: Cue;
  progress: ReturnType<typeof useTransform<number, number>>;
  index: number;
  count: number;
  trackVh: number;
  isLast: boolean;
  active: boolean;
  ctaLabel: string;
  ctaHref: string;
  ctaSize?: number;
}) {
  const opacity = useTransform(progress, (p) => cueOpacity(p, index, count, trackVh));
  const y = useTransform(progress, (p) => `${(1 - cueOpacity(p, index, count, trackVh)) * -48}px`);

  return (
    <motion.div className="absolute inset-x-0 top-0" style={{ opacity, y }}>
      {/* A tight shadow plus a hairline stroke in the text's own color: GFS
          Didot has one thin weight, and its hairlines vanish on bright frames. */}
      <span className="font-display text-base font-bold uppercase tracking-[0.16em] text-accent-light [text-shadow:0_1px_2px_rgba(5,32,26,0.95),0_0_12px_rgba(5,32,26,0.7)] [-webkit-text-stroke:0.25px_currentColor] md:text-lg">
        <Sized scale={cue.sizes?.eyebrow}>{cue.eyebrow}</Sized>
      </span>
      <h2 className="mt-3 font-display text-[clamp(2rem,4.4vw,3.2rem)] font-bold leading-[1.05] text-neutral-100 [text-shadow:0_1px_2px_rgba(5,32,26,0.95),0_0_14px_rgba(5,32,26,0.7),0_2px_28px_rgba(5,32,26,0.6)] [-webkit-text-stroke:0.45px_currentColor]">
        <Sized scale={cue.sizes?.title}>{cue.title}</Sized>
      </h2>
      {cue.body && (
        <p className="mt-4 max-w-md text-lg text-neutral-200 [text-shadow:0_2px_16px_rgba(5,32,26,0.7)] md:text-xl">
          <Sized scale={cue.sizes?.body}>{cue.body}</Sized>
        </p>
      )}
      {!!cue.extra?.length && (
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1">
          {cue.extra.map((field, i) => (
            <div
              key={i}
              className="flex gap-1.5 text-base text-neutral-200 [text-shadow:0_2px_12px_rgba(5,32,26,0.7)]"
              // em against the 16px it inherits, so it scales text-base (1rem)
              style={sizeStyle(cue.sizes?.extra)}
            >
              <dt className="font-semibold text-accent-light">{field.label}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {isLast && (
        <div className="pointer-events-auto mt-7" style={{ pointerEvents: active ? 'auto' : 'none' }}>
          <a
            href={ctaHref}
            className="inline-block rounded-full bg-accent px-8 py-3 text-base font-semibold text-primary-dark transition-transform hover:-translate-y-0.5"
          >
            <Sized scale={ctaSize}>{ctaLabel}</Sized>
          </a>
        </div>
      )}
    </motion.div>
  );
}
