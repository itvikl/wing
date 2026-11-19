'use client';

import { useEffect, useState } from 'react';
import { flightVh } from '@/lib/seeWingsTiming';

/**
 * "Skip to projects": a quiet pill on the flight's bottom corner for whoever
 * doesn't want the film. It's a plain link to #projects; SeeWingsExperience
 * catches the click, has the engine cut to the end and play its hand-off,
 * then glides the page down to the projects.
 *
 * On the start side (right in Hebrew, left in English), opposite the
 * WhatsApp and accessibility buttons on the end side. Shown only while the
 * flight is on screen: gone once its hand-off starts, back if the visitor
 * scrolls up into the flight again.
 */
export function SeeWingsSkip({ label, href, trackVh }: { label: string; href: string; trackVh: number }) {
  const [inFlight, setInFlight] = useState(true);

  useEffect(() => {
    const update = () => setInFlight(window.scrollY < trackVh * flightVh() - 2);
    const onPortal = () => setInFlight(false);
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('sw:portal', onPortal);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('sw:portal', onPortal);
    };
  }, [trackVh]);

  return (
    <a
      href={href}
      aria-hidden={!inFlight}
      tabIndex={inFlight ? undefined : -1}
      className={`group fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] start-5 z-[60] flex h-11 items-center gap-2 rounded-full border border-accent-light/40 bg-primary-dark/55 px-4 text-[15px] text-neutral-100 shadow-[0_10px_30px_-8px_rgba(5,32,26,0.6)] backdrop-blur-md transition-[opacity,background-color,border-color] duration-300 hover:border-accent-light hover:bg-primary-dark/75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-light md:h-10 ${
        inFlight ? 'opacity-100' : 'pointer-events-none opacity-0'
      }`}
    >
      {label}
      <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4 text-accent-light transition-transform duration-300 group-hover:translate-y-0.5">
        <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </a>
  );
}
