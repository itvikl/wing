'use client';

import { motionValue, type MotionValue } from 'framer-motion';

// The page's scroll position as one shared motion value, for the overlays on
// the flight (captions, flying logo, progress bar).
//
// framer-motion's useScroll() did this job before. On every scroll event it
// also measured the whole page's scroll height and width and tracked
// velocity, and a phone pays for that with a forced layout. During a flight
// step the scroll moves on every display frame, so on a mid-range Android
// that work alone held the main thread long enough to drop video frames.
// This value reads only window.scrollY, once per scroll event, for all of
// them together.
let shared: MotionValue<number> | null = null;

export function windowScrollY(): MotionValue<number> {
  if (shared) return shared;
  shared = motionValue(typeof window === 'undefined' ? 0 : window.scrollY);
  if (typeof window !== 'undefined') {
    const mv = shared;
    window.addEventListener('scroll', () => mv.set(window.scrollY), { passive: true });
  }
  return shared;
}

// The window's size, kept from the last resize. Reading innerWidth /
// innerHeight straight after a style change forces a layout in Chrome, and
// the flying logo read them on every scroll frame.
let size: { w: number; h: number } | null = null;

export function viewportSize(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 0, h: 0 };
  if (!size) {
    const s = { w: window.innerWidth, h: window.innerHeight };
    size = s;
    window.addEventListener('resize', () => { s.w = window.innerWidth; s.h = window.innerHeight; }, { passive: true });
  }
  return size;
}
