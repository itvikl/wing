/* ============================================================================
   scroll-world — portable scroll-scrubbed camera-flight engine
   ----------------------------------------------------------------------------
   Framework-agnostic. Vanilla JS, zero dependencies. It builds its own DOM and
   injects its own (namespaced) CSS into a container you give it, so it drops into
   plain HTML, Next.js (call from a ref/useEffect), Vue (onMounted), a server-
   rendered page, anything.

   USAGE
     mountScrollWorld(document.getElementById('world'), {
       brand: { name: 'Pearl & Co.', href: '#top' },
       diveScroll: 1.3,   // viewport-heights of scroll per dive clip
       connScroll: 0.9,   // ...per connector clip
       hint: 'scroll to fly in',
       nav: true,         // show the top section nav
       atmosphere: true,  // subtle gradient + drifting particles behind the clips
       stream: false,     // true = stream clips via Range requests instead of whole-file Blobs
       sections: [
         { id, label, still, stillMobile, clip, clipMobile, accent,
           scroll: 1.6,   // optional per-section override of diveScroll — more scroll
                          // distance = a slower, longer dwell in this scene
           linger: 0.5,   // optional 0..1 — remaps time so the camera settles mid-scene
                          // (exactly where the copy peaks) and moves quicker at the
                          // edges. 0 = linear (default). Keep ≤ 0.6; 1 = full pause.
           eyebrow, title, body, tags:[…],
           cta:{ primary:{label,href}, secondary:{label,href} } }, // last section only
         …
       ],
       connectors: [clipUrl, …],          // length = sections.length - 1 (nulls allowed)
       connectorsMobile: [clipUrl, …],    // optional lighter connectors for phones (same length)

   MOBILE (the clipMobile/connectorsMobile variants are the opt-in mobile version;
   the rest of the phone handling below is always on)
     The engine is phone-aware out of the box: on a coarse-pointer / ≤860px viewport it
       - loads `clipMobile` / `connectorsMobile` when provided, in portrait only (a
         landscape phone gets the desktop clip) — encode these smaller +
         tighter-GOP — seek cost on a phone decoder is dominated by frames-from-keyframe,
         so a 720p, -g 4 file scrubs far smoother than the 1080p desktop master; see
         pipeline.md). Falls back to the desktop `clip` if no mobile variant is given.
       - uses `stillMobile` as the scene poster when provided (pair it with native 9:16
         clipMobile renders so the poster matches the portrait video's first frame instead
         of flashing from a landscape crop). Chosen once at mount; a desktop resize into
         phone width keeps the desktop poster (clips still switch via isMobile()).
       - coalesces seeks (never issues a new currentTime while the decoder is still
         `seeking`) so fast flicks can't pile up and freeze the video.
       - keeps the still as a live poster until the clip actually paints its first frame,
         and primes each video (muted play→pause) on first touch — this is what stops iOS
         from showing a blank scene before the first seek.
       - drops the drifting particles and ignores URL-bar-only resizes (no scroll jump).
     Nothing here is required — a config with only `clip`/`connectors` still works on
     phones; the mobile variants just make it lighter and smoother.

   THEME (CSS custom properties; set on the container or :root to override)
     --sw-bg         page background (match your scene bg for seamless posters)
     --sw-ink        primary text
     --sw-ink-soft   secondary text
     --sw-accent     default accent (each section overrides via its `accent`)
     --sw-font-display / --sw-font-body

   REQUIREMENTS ON YOUR ASSETS
     - clips encoded native-res, crf~20, -g 8, +faststart, no audio (see pipeline.md)
     - connectors' endpoints are the neighbouring dives' ACTUAL frames (see SKILL Step 5)
     - (optional) mobile variants at ~720p, -g 4 for smoother phone scrubbing
   By default the engine loads each clip as a Blob (always seekable) and scrubs currentTime;
   that does NOT depend on HTTP byte-range support, but scroll stays gated until the whole
   first clip has downloaded. With `stream: true` the browser fetches clips in ranges and
   the gate opens once the first frames can play; that needs Range (206) support.
   ========================================================================== */

function mountScrollWorld(container, config) {
  // The flight runs the same for everyone. It only moves when the visitor
  // scrolls, and the OS motion setting is off on many ordinary machines
  // (Windows' "Animation effects" switch reports prefers-reduced-motion), so
  // honouring it here swapped the film for stills and visitors read that as a
  // broken video. Only the decorative, self-running particles still respect it.
  const reduce = false;
  const reduceDecor = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Phone detection. `coarse` is captured once (input type doesn't change mid-session);
  // the ≤860px query is read live via isMobile() so a desktop resize/DevTools toggle
  // switches sources and seek behaviour without a reload.
  const coarse = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const smallMQ = window.matchMedia('(max-width: 860px)');
  const isMobile = () => coarse || smallMQ.matches;
  // The mobile clip is a portrait (3:4) crop, so it only fits a portrait
  // screen: a landscape phone or tablet loads the desktop clip instead.
  const portraitMQ = window.matchMedia('(orientation: portrait)');
  const wantsMobileClip = () => isMobile() && portraitMQ.matches;
  const SECTIONS = config.sections || [];
  const CONNECTORS = config.connectors || [];
  const CONNECTORS_M = config.connectorsMobile || [];
  const DIVE_W = config.diveScroll || 1.3;
  const CONN_W = config.connScroll || 0.9;
  const CROSSFADE = (config.crossfade != null) ? config.crossfade : 0.12;  // seam dissolve width (vh)
  // stream: hand the video element the clip URL and let the browser fetch it
  // in ranges, instead of downloading the whole file as a Blob first. The
  // first-frame gate then opens as soon as the opening frames can play rather
  // than after the full download. Needs a server that answers Range requests
  // (206) and +faststart clips (moov before mdat).
  const STREAM = !!config.stream;
  const N = SECTIONS.length;
  if (!N) return { dispose() {} };

  // Torn down on dispose(): stops the rAF loop, removes every window-level
  // listener registered below, clears the pending portal-transition timer, and
  // revokes each clip's Blob URL. Without this, a caller that mounts a new
  // instance on top of an old one (e.g. a client-side route change that keeps
  // the page alive) leaks listeners/rAF/video blobs without bound.
  let disposed = false;
  const objectUrls = [];
  let portalTimeout = null;

  injectCSS();
  container.classList.add('sw-root');
  // The host has no header of its own after the flight, so the topbar stays
  // on as the page's nav instead of fading out at the hand-off.
  if (config.keepTopbar) container.classList.add('sw-keep-topbar');

  // ---- build the interleaved segment chain: dive0, conn0, dive1, … diveN-1 ----
  const SEGMENTS = [];
  SECTIONS.forEach((s, i) => {
    const dive = { kind: 'dive', si: i, clip: s.clip, clipM: s.clipMobile, clipR: s.clipRev, clipRM: s.clipRevMobile,
                   still: s.still, stillM: s.stillMobile,
                   accent: s.accent, w: s.scroll || DIVE_W, linger: s.linger || 0, zoomBeats: s.zoomBeats || [],
                   restStills: s.restStills || [] };
    SEGMENTS.push(dive);
    s._seg = dive;
    // A connector is optional: if connectors[i] is falsy, the two dives simply
    // crossfade directly (no fly-over). Lets a page complete even when a
    // connector can't be generated (e.g. a content-filter false-positive).
    if (i < N - 1 && CONNECTORS[i]) {
      SEGMENTS.push({ kind: 'conn', si: i, clip: CONNECTORS[i], clipM: CONNECTORS_M[i],
                      still: SECTIONS[i + 1].still, stillM: SECTIONS[i + 1].stillMobile,
                      accent: SECTIONS[i + 1].accent, w: CONN_W });
    }
  });
  const NSEG = SEGMENTS.length;
  // The clip the first-frame gate waits on (see closeGate). Null under reduced
  // motion, where clips never load and there's nothing to wait for.
  const gateSeg = reduce ? null : (SEGMENTS.find(s => s.clip) || null);

  // ---- DOM ----
  const sky = el('div', 'sw-sky');
  if (config.atmosphere !== false) {
    sky.appendChild(el('div', 'sw-sky__grad'));
    sky.appendChild(el('div', 'sw-sky__glow'));
  }
  const particles = el('div', 'sw-particles'); sky.appendChild(particles);

  const scrollbar = el('div', 'sw-scrollbar');
  const scrollbarFill = el('span'); scrollbar.appendChild(scrollbarFill);

  const topbar = el('div', 'sw-topbar');
  if (config.brand) {
    const brand = el('a', 'sw-brand'); brand.href = (config.brand.href || '#');
    brand.appendChild(el('span', 'sw-brand__mark'));
    const nm = el('span', 'sw-brand__name'); nm.textContent = config.brand.name || ''; brand.appendChild(nm);
    topbar.appendChild(brand);
  }
  // `navLinks` (real {label,href} anchors, e.g. to sections on the page below
  // this experience) takes over the topbar nav entirely; without it, nav falls
  // back to jump-to-section buttons for each dive (see the SECTIONS loop below).
  const navLinks = config.navLinks || null;
  const nav = el('nav', 'sw-nav');
  if (navLinks ? navLinks.length > 0 : config.nav !== false) topbar.appendChild(nav);
  if (navLinks) {
    navLinks.forEach(n => {
      const a = el('a', 'sw-nav__item'); a.href = n.href || '#'; a.textContent = n.label || '';
      // `size`: a multiple of the item's 1rem, from the host's per-field text sizes.
      if (n.size && n.size !== 1) a.style.fontSize = n.size + 'rem';
      nav.appendChild(a);
    });
  }
  // Grouped so a single margin-inline-start:auto on the wrapper pins both to
  // the topbar's end edge, regardless of which of the two is present.
  const topEnd = el('div', 'sw-topbar__end');
  // `phone` {href, label, aria}: a tel: pill with the number beside the icon
  // on wide screens, the icon alone where the centered nav needs the room.
  if (config.phone && config.phone.href) {
    const p = el('a', 'sw-topphone'); p.href = config.phone.href;
    p.setAttribute('aria-label', config.phone.aria || config.phone.label || '');
    p.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
    const num = el('span'); num.dir = 'ltr'; num.textContent = config.phone.label || '';
    p.appendChild(num);
    topEnd.appendChild(p);
  }
  // `email` {href, label, aria}: an icon pill beside the phone where the bar
  // has room (≥1100px), and the address as the last line of the phone menu,
  // since the bar itself is full beside the flying logo on a phone.
  if (config.email && config.email.href) {
    const m = el('a', 'sw-topmail'); m.href = config.email.href;
    m.setAttribute('aria-label', config.email.aria || config.email.label || '');
    m.title = config.email.label || '';
    m.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>';
    topEnd.appendChild(m);
    if (nav.parentNode) {
      const mi = el('a', 'sw-nav__item sw-nav__mail'); mi.href = config.email.href;
      mi.dir = 'ltr'; mi.textContent = config.email.label || '';
      nav.appendChild(mi);
    }
  }
  // `lang.items`: both languages in a fixed order ("EN | עב"), the current one
  // plain text in gold, the other a link. Falls back to a single link.
  if (config.lang && Array.isArray(config.lang.items) && config.lang.items.length) {
    const l = el('span', 'sw-toplang'); l.dir = 'ltr';
    config.lang.items.forEach((it, i) => {
      if (i) { const sep = el('i'); sep.textContent = '|'; sep.setAttribute('aria-hidden', 'true'); l.appendChild(sep); }
      const node = it.href ? el('a') : el('b');
      if (it.href) node.href = it.href;
      if (it.lang) node.lang = it.lang;
      if (it.aria) node.setAttribute('aria-label', it.aria);
      if (!it.href) node.setAttribute('aria-current', 'true');
      node.textContent = it.text || '';
      l.appendChild(node);
    });
    topEnd.appendChild(l);
  } else if (config.lang && config.lang.label) {
    const l = el('a', 'sw-toplang'); l.href = config.lang.href || '#'; l.textContent = config.lang.label;
    topEnd.appendChild(l);
  }
  if (config.cta && config.cta.label) {
    const c = el('a', 'sw-topcta'); c.href = config.cta.href || '#'; c.textContent = config.cta.label;
    if (config.cta.size && config.cta.size !== 1) c.style.fontSize = config.cta.size + 'rem';
    topEnd.appendChild(c);
  }
  // Phones have no room for the centered pill nav beside the CTA, so it hides
  // there (see the ≤860px block) and this button drops the same links down as
  // a panel instead. Closes on a pick, a tap outside, Escape or a scroll.
  let menuBtn = null;
  let menuOpen = false;
  let menuOpenedAt = 0;
  function setMenu(open) {
    if (!menuBtn || open === menuOpen) return;
    menuOpen = open;
    menuOpenedAt = window.scrollY;
    topbar.classList.toggle('is-menu-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
  }
  if (nav.parentNode) {
    menuBtn = el('button', 'sw-menu'); menuBtn.type = 'button';
    menuBtn.setAttribute('aria-label', config.menuLabel || 'Menu');
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.appendChild(el('i'));
    menuBtn.addEventListener('click', () => setMenu(!menuOpen));
    nav.addEventListener('click', (e) => { if (e.target.closest('.sw-nav__item')) setMenu(false); });
    topEnd.appendChild(menuBtn);
  }
  const onMenuOutside = (e) => { if (menuOpen && !topbar.contains(e.target)) setMenu(false); };
  const onMenuKey = (e) => { if (menuOpen && e.key === 'Escape') { setMenu(false); menuBtn.focus(); } };
  // A real scroll, not the tail of a swipe's momentum still settling as the
  // button is tapped.
  const onMenuScroll = () => { if (menuOpen && Math.abs(window.scrollY - menuOpenedAt) > 40) setMenu(false); };
  document.addEventListener('pointerdown', onMenuOutside);
  document.addEventListener('keydown', onMenuKey);
  window.addEventListener('scroll', onMenuScroll, { passive: true });
  if (topEnd.children.length) topbar.appendChild(topEnd);

  const stage = el('div', 'sw-stage');
  const copylayer = el('div', 'sw-copylayer');
  const route = el('div', 'sw-route');
  const hint = el('div', 'sw-hint');
  const hintText = el('span'); hintText.textContent = config.hint || 'scroll'; hint.appendChild(hintText);
  hint.appendChild(el('i'));
  // Download progress for the first clip, shown in place of the wheel icon
  // while the first-frame gate holds scroll (see closeGate).
  const hintBar = el('b', 'sw-hint__bar');
  const hintFill = el('span'); hintBar.appendChild(hintFill);
  hint.appendChild(hintBar);
  const track = el('div', 'sw-track');

  // A single-section experience has nowhere to jump to, so the chapter-dot
  // rail is skipped entirely rather than showing one inert dot.
  const layers = [sky, scrollbar, topbar, stage, copylayer, hint, track];
  if (N > 1) layers.splice(4, 0, route);
  layers.forEach(n => container.appendChild(n));

  // segment scenes
  SEGMENTS.forEach((s, i) => {
    const scene = el('div', 'sw-scene'); scene.style.setProperty('--sw-accent', s.accent || '');
    const img = el('img', 'sw-scene__still'); img.alt = '';
    // The first poster is the page's opening frame: fetch it now, at high
    // priority. Later scenes stay lazy until the flight gets near them.
    if (i === 0) { img.loading = 'eager'; img.fetchPriority = 'high'; }
    else { img.decoding = 'async'; img.loading = 'lazy'; }
    const poster = (isMobile() && s.stillM) ? s.stillM : s.still;
    if (poster) img.src = poster;
    scene.appendChild(img); stage.appendChild(scene);
    // Sharp stills of single clip frames, faded in over the video while the
    // flight rests on that frame (see raf) — a fast camera move bakes motion
    // blur into the footage itself, which no encode can take back out.
    s.rests = (s.restStills || []).map(r => {
      const ri = el('img', 'sw-scene__rest'); ri.alt = ''; ri.decoding = 'async';
      ri.src = (isMobile() && r.srcMobile) ? r.srcMobile : r.src;
      scene.appendChild(ri);
      return { t: r.t, window: r.window || 0.1, img: ri, on: false };
    });
    s.el = scene; s.img = img; s.video = null; s.hasClip = false;
    s.loading = false; s.ready = false; s.cur = 0; s.target = 0; s.visible = false;
    s.reqFrame = -1; s.rev = null; s.revLoading = false; s.revReady = false; s.revFrame = -1;
  });

  // per-section copy / route / nav
  const copies = [], dots = [];
  SECTIONS.forEach((s, i) => {
    const c = el('article', 'sw-copy'); c.style.setProperty('--sw-accent', s.accent || '');
    // The "01 / 03" counter labels a section's own copy. A host that renders
    // the copy itself (SeeWingsCues) passes none, and a bare counter then sat
    // over that host's captions for the first half of the flight.
    const hasCopy = !!(s.eyebrow || s.title || s.body || (s.tags && s.tags.length) || s.cta);
    c.innerHTML =
      // A single-scene flight has nothing to count ("01 / 01") either.
      (hasCopy && N > 1 ? `<span class="sw-copy__num">${pad(i + 1)} / ${pad(N)}</span>` : '') +
      (s.eyebrow ? `<span class="sw-copy__eyebrow">${esc(s.eyebrow)}</span>` : '') +
      (s.title ? `<h2 class="sw-copy__title">${esc(s.title)}</h2>` : '') +
      (s.body ? `<p class="sw-copy__body">${esc(s.body)}</p>` : '') +
      (s.tags && s.tags.length ? `<ul class="sw-copy__tags">${s.tags.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '') +
      (s.cta ? `<div class="sw-copy__cta">${ctaBtns(s.cta)}</div>` : '');
    c.__empty = !hasCopy;
    copylayer.appendChild(c); copies.push(c);

    if (N > 1) {
      const dot = el('button', 'sw-route__dot'); dot.style.setProperty('--sw-accent', s.accent || '');
      dot.innerHTML = `<span class="sw-route__label">${esc(s.label || '')}</span><i></i>`;
      dot.addEventListener('click', () => jumpTo(i)); route.appendChild(dot); dots.push(dot);
    }

    if (!navLinks && config.nav !== false) {
      const b = el('button', 'sw-nav__item'); b.textContent = s.label || '';
      b.addEventListener('click', () => jumpTo(i)); nav.appendChild(b);
    }
  });

  // ---- math ----
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };
  // Per-section dwell: monotone remap of scroll→time so the camera settles mid-scene
  // (where the copy peaks) and moves quicker near the seams. L=0 linear, L=1 full
  // mid-scene pause. f(0)=0, f(1)=1 always, so seam frames are untouched.
  const lingerEase = (x, L) => { L = clamp(L); const c = x - 0.5; return (1 - L) * x + L * (4 * c * c * c + 0.5); };
  const smoothstep = (a, b, x) => { const c = clamp((x - a) / (b - a)); return c * c * (3 - 2 * c); };
  // Crops out a band along a clip's own timeline (e.g. foreground pedestrians
  // walking through a shot) without touching any other moment — a config-driven
  // alternative to a single global object-position, which can only nudge the
  // same crop for every frame of every scene. `beats` is [{from,to,scale}]: the
  // video is scaled up (top-anchored, so the crop is pushed off the BOTTOM, not
  // split evenly) between from..to, ramping over ZOOM_RAMP_S on each side so it
  // reads as the camera settling rather than a cut. Scales from overlapping
  // beats take the max, so authors don't have to worry about ordering.
  // A beat can set its own `rampIn`/`rampOut` (seconds): a top-anchored zoom
  // releasing while the camera moves the other way reads as a jolt unless
  // it's spread over enough footage.
  const ZOOM_RAMP_S = 0.5;
  const zoomForTime = (beats, t) => {
    let z = 1;
    for (const b of beats || []) {
      const rampIn = b.rampIn || ZOOM_RAMP_S, rampOut = b.rampOut || ZOOM_RAMP_S;
      const ramp = Math.min(smoothstep(b.from - rampIn, b.from, t), 1 - smoothstep(b.to, b.to + rampOut, t));
      z = Math.max(z, 1 + (b.scale - 1) * clamp(ramp));
    }
    return z;
  };
  // ---- idle-snap: once scrolling genuinely stops, ease to the nearest "rest"
  // beat instead of leaving the reader wherever momentum happened to drop them.
  // `config.restBeats` is [0..1] fractions of the TOTAL track (not seconds —
  // the engine doesn't know the caller's seconds-per-track mapping once
  // sections/connectors are involved; the caller does that conversion, see
  // SeeWingsExperience). Debounced on scrollY going idle (no new scroll event
  // for IDLE_MS), never on raw wheel/touch deltas — this project already tried
  // intercepting the gesture itself once (see seeWingsTiming.ts's SECTION_VH
  // comment) and it fought the reader's own scroll direction. Watching the
  // RESULT (scroll position has stopped changing) instead of the INPUT means
  // it only ever nudges where you already landed, after you've finished
  // scrolling — it can't fight a flick mid-flight because it never runs
  // during one. ----
  const REST_FR = (config.restBeats || []).slice().sort((a, b) => a - b);
  const IDLE_MS = 220;
  const SNAP_DURATION_S = 0.7;
  let idleTimer = null, snapping = false;
  function armIdleSnap() {
    if (!REST_FR.length || reduce) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(trySnap, IDLE_MS);
  }
  function trySnap() {
    // gated: first-frame load lock. portalLocking/portalPlayed: the end-of-
    // flight hand-off already owns scroll — never fight either lock, and
    // never snap once the reader has scrolled on into the real page below.
    if (snapping || stepping || gated || portalLocking || portalPlayed) return;
    const y = window.scrollY || window.pageYOffset;
    if (y <= 0 || y >= totalW * vh - 1) return;
    let targetF = REST_FR[0], bestDist = Infinity;
    for (const f of REST_FR) {
      const d = Math.abs(f * totalW * vh - y);
      if (d < bestDist) { bestDist = d; targetF = f; }
    }
    const targetY = targetF * totalW * vh;
    if (Math.abs(targetY - y) < 2) return;
    snapping = true;
    const lenis = window.__lenis;
    if (lenis && lenis.scrollTo) {
      lenis.scrollTo(targetY, { duration: SNAP_DURATION_S, onComplete: () => { snapping = false; } });
    } else {
      window.scrollTo({ top: targetY, behavior: 'smooth' });
      setTimeout(() => { snapping = false; }, SNAP_DURATION_S * 1000 + 80);
    }
  }
  // ---- step-scroll: every gesture flies to the NEXT rest beat in the
  // direction the reader scrolled — one wheel burst / swipe / key press = one
  // station, never a partial scrub. Unlike the old snap-back (see
  // seeWingsTiming.ts's SECTION_VH comment) it always moves WITH the gesture,
  // so it can't fight the reader's direction. A trackpad flick arrives as a
  // long burst of wheel events (inertia keeps firing for ~1s); only the first
  // event of a burst counts, and a new burst needs WHEEL_QUIET_MS of silence,
  // so one flick can't skip two stations. Past the last rest beat the next
  // step goes to the end of the track, where the portal hand-off takes over.
  // Idle-snap above stays as the fallback for input this can't see (dragging
  // the scrollbar). Enabled by `config.stepScroll` + `config.restBeats`.
  // `config.stepInterrupt` sets what a NEW gesture does mid-flight: 'lock'
  // (default) ignores it; 'boost' re-aims at the stop after the current target
  // and speeds up (each extra gesture adds 1x, up to STEP_BOOST_MAX), or turns
  // back to the stop behind when the gesture reverses direction. ----
  const STEP_ON = !!config.stepScroll && REST_FR.length > 0 && !reduce;
  // A step's duration is proportional to the distance it covers:
  // `stepTrackSeconds` is how long crossing the whole track would take.
  const STEP_TRACK_S = config.stepTrackSeconds || 6.4;
  const STEP_MIN_S = 0.5;
  const WHEEL_QUIET_MS = 180;
  const SWIPE_MIN_PX = 40;
  // A step cruises at the clip's own speed and only ramps up and brakes over
  // STEP_RAMP_S at its ends (a trapezoid velocity profile). The footage is a
  // camera that never stops; the old sine ease spent the last second of every
  // step in slow motion, which read as a creeping zoom-in onto each stop.
  const STEP_RAMP_S = 0.35;
  // Position over t in 0..1 for ramps taking `aIn` / `aOut` of the duration.
  const trapezoid = (aIn, aOut) => {
    const k = 1 / (1 - aIn / 2 - aOut / 2);   // cruise speed, so the whole move covers exactly 1
    return t => {
      if (t < aIn) return k * t * t / (2 * aIn);
      if (t > 1 - aOut) return 1 - k * (1 - t) * (1 - t) / (2 * aOut);
      return k * (t - aIn / 2);
    };
  };
  // For flyToEnd: a quick shortcut through the whole flight, not a step.
  const easeInOutSine = t => -(Math.cos(Math.PI * t) - 1) / 2;
  const STEP_BOOST = config.stepInterrupt === 'boost';
  // `config.stepBoostMax` caps it lower where the decoder can't keep up
  // (phones: past 2x a 48fps clip asks for more seeks than they can paint,
  // and the camera skips instead of speeding up).
  const STEP_BOOST_MAX = config.stepBoostMax || 4;
  // `config.stepCalmFrom` (fraction of the track): a stretch from that stop
  // onward that always plays at the clip's own speed. A boost can carry the
  // camera up to that stop but never past it, and a forward gesture while
  // flying from it is ignored. Without it, eager swipes doubled the speed right
  // where the camera enters the apartment, and the glass doorway went by in
  // ~0.7s with a third of its frames painted (the entry read as skipped).
  const STEP_CALM_FR = config.stepCalmFrom;
  let stepping = false, stepTimer = null, lastWheelT = 0, burstUsed = false, touchY0 = null;
  let stepTargetY = 0, stepDir = 0, stepSpeed = 1;
  // Going back covers footage the reader has already seen, so it flies faster
  // (`stepBackSpeed`, a multiple of the forward speed) and skips a stop lying
  // right behind it: the last stop sits ~0.05s before the clip's end, so the
  // first step back from the end used to move ~40px and read as a dead
  // gesture. A further gesture while flying back carries on to the stop
  // before, even in 'lock' mode, so a few quick ones rewind to the start.
  const STEP_BACK_SPEED = config.stepBackSpeed || 1;
  // 'frame': back at exactly one clip frame per screen refresh (1.25x on a
  // 60Hz screen, 1.875x at 90Hz, 2.5x at 120Hz). At a flat 2x a 60Hz phone
  // showed 1.6 clip frames per refresh, an uneven 1-2-1-2 that read as the
  // picture jumping; one frame per refresh never skips or repeats one.
  const backSpeed = () => {
    if (STEP_BACK_SPEED !== 'frame') return STEP_BACK_SPEED;
    return clamp(displayHz() / (config.fps || 24), 1.25, 2.5);
  };
  // The screen's refresh rate, from the median rAF interval (see raf),
  // snapped to the rates phones actually run at.
  const rafGaps = [];
  function displayHz() {
    if (rafGaps.length < 10) return 60;
    const g = rafGaps.slice().sort((a, b) => a - b)[rafGaps.length >> 1];
    const hz = 1000 / g;
    return [60, 90, 120, 144].reduce((best, h) => Math.abs(h - hz) < Math.abs(best - hz) ? h : best, 60);
  }
  const BACK_MIN_GAP = 0.02;   // fraction of the track: a stop nearer than this behind is skipped
  const chaining = dir => stepping && (STEP_BOOST || (dir < 0 && stepDir < 0));
  // Only inside the flight itself: below its end the real page scrolls natively.
  const stepActive = () => STEP_ON && !gated && !portalLocking && (window.scrollY || window.pageYOffset) < totalW * vh - 1;
  // The tail buffer after the flight (see layout()) plus the top of the page
  // below it. Scrolling up through it natively showed nothing for ~0.7vh of
  // wheel (the stage stays done and the host keeps its content pinned), so a
  // backward gesture here cuts straight back to the flight's last frame.
  const inTail = () => {
    if (!STEP_ON || gated || portalLocking) return false;
    const y = window.scrollY || window.pageYOffset;
    return y >= totalW * vh - 1 && y <= (totalW + Math.max(CROSSFADE, 0.7)) * vh + 2;
  };
  // Where that cut lands: just inside the flight's end, on its last frame.
  // 3px in, so a forward step still finds the end as its next stop (a step
  // needs more than 2px to go) instead of the wheel being swallowed there.
  const lastFrameY = () => totalW * vh - 3;
  function cutTo(targetY) {
    const lenis = window.__lenis;
    if (lenis && lenis.scrollTo) { lenis.scrollTo(targetY, { immediate: true, force: true }); return; }
    const prev = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, targetY);
    document.documentElement.style.scrollBehavior = prev;
  }
  function step(dir) {
    const boosting = chaining(dir);
    if (stepping && !boosting) return;
    const y = window.scrollY || window.pageYOffset;
    const end = totalW * vh;
    // Already headed for (or past) the calm stop: a forward boost would rush
    // the calm stretch, so the camera carries on to where it was going at the
    // speed it had. Not a plain return: the swipe's touchstart has already
    // reached Lenis, which stops its running animation on any touch, so an
    // ignored swipe left the camera frozen mid-flight.
    const calm = boosting && dir > 0 && stepDir > 0 && STEP_CALM_FR != null && stepTargetY >= STEP_CALM_FR * end - 2;
    const stops = REST_FR.map(f => f * end).concat(end);
    // Mid-flight in the same direction, count from where the camera is
    // already headed; past the last stop there's nothing further, so just
    // hurry on to the current target.
    const from = boosting && dir === stepDir ? stepTargetY : y;
    const backGap = Math.max(2, BACK_MIN_GAP * end);
    const next = calm ? null : dir > 0 ? stops.find(s => s > from + 2) : stops.slice().reverse().find(s => s < from - backGap);
    const targetY = next != null ? next : (boosting && dir === stepDir ? stepTargetY : null);
    if (targetY == null) return;
    stepSpeed = calm ? stepSpeed : boosting ? Math.min(stepSpeed + 1, STEP_BOOST_MAX) : 1;
    stepTargetY = targetY; stepDir = dir;
    const speed = stepSpeed * (dir < 0 ? backSpeed() : 1);
    stepAskedAt = performance.now();
    // A re-aim starts with the camera already moving, so it gets no ramp-up
    // (easing in again would stall it mid-flight). Each ramp costs half its
    // length in distance, so it's added on top to keep the cruise at speed.
    const rampIn = boosting ? 0 : STEP_RAMP_S;
    const dur = Math.max(STEP_MIN_S, STEP_TRACK_S * Math.abs(targetY - y) / end / speed + (rampIn + STEP_RAMP_S) / 2);
    const easing = trapezoid(Math.min(rampIn / dur, 0.5), Math.min(STEP_RAMP_S / dur, 0.5));
    stepping = true;
    clearTimeout(idleTimer);
    // Leaving a stop that shows a sharp still: fade the still out first and
    // only then move, or the still and the moving clip cross-dissolve into a
    // double picture (the camera is fast at these stops).
    const hold = hideRestStills() ? REST_OUT_MS : 0;
    // Played rather than scrubbed where the clip allows it (see playStep).
    const usePlay = canPlay(dir);
    // Released on a timer rather than Lenis' onComplete, which never fires if
    // something stops the animation midway — that would leave every later
    // gesture ignored for the rest of the visit. A played step ends itself
    // when the clip reaches the stop; its timer is only a safety net for a
    // decoder that stalls, so it's given room.
    clearTimeout(stepTimer);
    stepTimer = setTimeout(() => {
      stepTimer = null;
      if (play) finishPlay(); else stepping = false;
    }, (usePlay ? dur * 1600 + 1500 : dur * 1000 + 80) + hold);
    const go = () => {
      if (usePlay && playStep(targetY, dir, speed, boosting)) return;
      if (dbgEl) {
        const s0 = SEGMENTS[0];
        dbgLog(`${dir > 0 ? 'FWD' : 'BACK'} SCRUBBED (old way)  speed ${speed.toFixed(2)}x\nwhy: ${!PLAY_STEPS ? 'played steps off' : !s0.ready ? 'clip not ready' : dir < 0 ? (s0.rev ? 'reversed clip still loading' : s0.revLoading ? 'reversed clip downloading' : 'no reversed clip') : '?'}`);
      }
      // A played step in the other direction that can't carry on as one
      // (the reversed clip isn't in yet): hand back to the scrub from here.
      if (play) abortPlay();
      const lenis = window.__lenis;
      if (lenis && lenis.scrollTo) lenis.scrollTo(targetY, { duration: dur, easing, force: true });
      else window.scrollTo({ top: targetY, behavior: 'smooth' });
    };
    if (hold) setTimeout(go, hold); else go();
  }

  // ---- played steps (`config.playSteps`): a step plays the clip as video
  // instead of seeking it frame by frame. Scrubbing asks the decoder for a
  // seek on every frame (48 a second); a phone decoder can't keep up — it
  // flushes and re-decodes from a keyframe each time — so the flight ran
  // uneven, and going back (every frame a fresh seek behind the last) was the
  // worst. Played video runs the decoder forward at the clip's own pace,
  // which every phone does smoothly. Going back plays a reversed copy of the
  // clip (`clipRev` / `clipRevMobile`), handed over on the same frame. The
  // scroll position follows the clip, so the host's captions keep in step,
  // and the stops land on the same frame as before. Speed is the video's
  // playbackRate, ramped up at the start and braked into the stop like the
  // scrubbed step's trapezoid. Single-scene only: the clip's time is the
  // track. Anything it can't do (no reversed clip yet, play() refused) falls
  // back to the scrubbed step. ----
  const PLAY_STEPS = !!config.playSteps && !reduce && NSEG === 1;
  const RATE_MIN = 0.25;          // a ramp starts and ends here (x the step's speed, floored at 0.25)
  const RATE_MAX = 4;             // past this the decoder drops frames instead of speeding up
  const RATE_QUANT = 8;           // playbackRate moves in 1/8 steps, so a ramp sets it a few times, not every frame
  let play = null;
  function canPlay(dir) {
    const s = PLAY_STEPS ? SEGMENTS[0] : null;
    if (!s || !s.ready || !s.video || autoplaying || !(s.video.duration > 0)) return false;
    return dir > 0 || (s.revReady && !!s.rev);
  }
  const clipFrames = s => Math.max(1, Math.round(s.video.duration * FPS));
  // The frame of the forward clip on screen right now.
  function shownFrame(s) {
    if (play && play.s === s) return frameFor(s, play.t);
    return s.reqFrame >= 0 ? s.reqFrame : frameFor(s, clamp(s.cur, 0, 0.999) * s.video.duration);
  }
  // Runs fn once `v` has painted its seek, or after `ms` regardless.
  function onceSeeked(v, fn, ms) {
    let done = false;
    const run = () => { if (done) return; done = true; v.removeEventListener('seeked', run); clearTimeout(tm); fn(); };
    const tm = setTimeout(run, ms);
    v.addEventListener('seeked', run);
  }
  function showRev(s, on) { if (s.rev) s.rev.classList.toggle('is-on', on); }
  function playStep(targetY, dir, speed, boosting) {
    const s = SEGMENTS[0];
    const end = totalW * vh;
    const dur = s.video.duration;
    const tT = clamp(targetY / end) * dur;
    speed = Math.min(speed, RATE_MAX);
    // Re-aimed mid-flight in the same direction: new stop and speed, no
    // fresh ramp (the camera is already moving).
    if (play && play.dir === dir) {
      Object.assign(play, { targetY, tT, speed });
      return true;
    }
    const t0 = play ? play.t : clamp(s.cur, 0, 0.999) * dur;
    const from = shownFrame(s);
    // Turning round mid-flight: stop where the camera is, set off the other way.
    if (play) stopPlayback(play);
    const p = play = { s, dir, targetY, tT, speed, t: t0, phase: 'arming', ramp: !boosting, startNow: 0, lastNow: 0 };
    armPlay(p, from);
    return true;
  }
  // Puts the right clip on screen at frame `from`, then sets it playing.
  function armPlay(p, from) {
    const s = p.s;
    const el = p.dir > 0 ? s.video : s.rev;
    const begin = () => {
      if (play !== p || disposed) return;
      showRev(s, p.dir < 0);
      p.phase = 'playing';
      p.startNow = performance.now();
      el.__swPlay = true;
      el.playbackRate = quantRate(p.ramp ? p.speed * RATE_MIN : p.speed);
      dbgStart(p, el);
      const pr = el.play();
      if (pr && pr.catch) pr.catch(() => { if (play === p) scrubFallback(p); });
    };
    if (p.dir < 0) {
      // The reversed clip's frame k is the forward clip's frame (frames-1-k).
      // Usually already waiting there (see armRev), so it sets off at once.
      const want = clipFrames(s) - 1 - from;
      p.preArmed = s.revFrame === want && !el.seeking && el.readyState >= 2;
      if (p.preArmed) { begin(); return; }
      s.revFrame = want;
      onceSeeked(el, begin, 400);
      el.currentTime = (want + 0.5) / FPS;
    } else if (s.rev && s.rev.classList.contains('is-on') || s.reqFrame !== from || el.seeking) {
      // Coming off the reversed clip (or a seek still landing): the forward
      // clip shows that frame first, then takes over.
      s.reqFrame = from;
      onceSeeked(el, begin, 400);
      el.currentTime = (from + 0.5) / FPS;
    } else begin();
  }
  const quantRate = r => Math.max(0.25, Math.round(r * RATE_QUANT) / RATE_QUANT);
  function stopPlayback(p) {
    for (const v of [p.s.video, p.s.rev]) if (v && v.__swPlay) { v.__swPlay = false; try { v.pause(); } catch (e) {} }
    // Played on its own, the forward clip stopped between frames: no longer
    // the frame the last seek asked for, so the next one must seek for real.
    if (p.dir > 0) p.s.reqFrame = -1;
    else p.s.revFrame = -1;
    dbgEnd(p);
  }
  // ---- the reversed clip waits on the frame a step back would start from,
  // so a swipe back sets off at once instead of first seeking it. And Chrome
  // on Android puts a paused video to sleep after a few seconds (it hands
  // its hardware decoder back), then takes a while to wake it on the next
  // seek: the reversed clip sits paused for as long as the reader goes
  // forward or reads, so a swipe back started late and stuttered. A seek on
  // the same frame every REV_WARM_MS keeps it awake. It's hidden, so these
  // seeks never show. ----
  const REV_WARM_MS = 4000;
  function armRev(s, force) {
    if (!s || !s.rev || !s.revReady || play || disposed) return;
    const want = clipFrames(s) - 1 - shownFrame(s);
    if (!force && s.revFrame === want) return;
    s.revFrame = want;
    try { s.rev.currentTime = (want + 0.5) / FPS; } catch (e) {}
  }
  const revWarmTimer = PLAY_STEPS ? setInterval(() => {
    const s = SEGMENTS[0];
    if (!play && !stepping && !document.hidden && s.rev && !s.rev.seeking) armRev(s, true);
  }, REV_WARM_MS) : null;
  // ---- ?debug=1 (`config.debug`): a small panel with the last step's
  // numbers, to read off a real phone. ----
  let dbgEl = null, stepAskedAt = 0;
  if (config.debug) {
    dbgEl = el('pre', 'sw-debug');
    dbgEl.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;margin:0;padding:6px 8px;font:11px/1.35 monospace;color:#0f0;background:rgba(0,0,0,.78);pointer-events:none;white-space:pre;border-radius:4px;max-width:96vw';
    dbgEl.textContent = 'debug: waiting for a step';
    document.body.appendChild(dbgEl);
  }
  const vq = v => (v && v.getVideoPlaybackQuality) ? v.getVideoPlaybackQuality() : null;
  function dbgStart(p, v) {
    if (!dbgEl) return;
    const q = vq(v);
    p.dbg = { v, t0: performance.now(), wait: Math.round(performance.now() - stepAskedAt), total: q ? q.totalVideoFrames : 0,
              dropped: q ? q.droppedVideoFrames : 0, f0: frameFor(p.s, p.t), raw0: v.currentTime, moved: 0 };
  }
  function dbgEnd(p) {
    if (!dbgEl || !p.dbg) return;
    const d = p.dbg, q = vq(d.v), secs = (performance.now() - d.t0) / 1000;
    const total = q ? q.totalVideoFrames - d.total : 0, dropped = q ? q.droppedVideoFrames - d.dropped : 0;
    const frames = Math.abs(frameFor(p.s, p.t) - d.f0);
    const s = p.s;
    dbgLog(`${p.dir > 0 ? 'FWD' : 'BACK'} played  speed ${p.speed.toFixed(2)}x  screen ${displayHz()}Hz\n` +
      `play() after ${d.wait}ms${p.dir < 0 ? (p.preArmed ? ' (pre-armed)' : ' (had to seek)') : ''}, moving after ${d.moved || '?'}ms\n` +
      `${secs.toFixed(2)}s, ${frames} clip frames, decoded ${total}, dropped ${dropped}\n` +
      `shown ${secs ? ((total - dropped) / secs).toFixed(1) : 0}/s  ` +
      `rev ${s.rev ? (s.revReady ? 'ready' : 'loading') : (s.revLoading ? 'downloading' : 'none')}`);
  }
  function dbgLog(txt) { if (dbgEl) dbgEl.textContent = txt; }
  // Called from raf for the playing scene. Moves the scroll to the clip,
  // sets the speed, and lands the step. Returns the forward clip's time.
  function tickPlay(now) {
    const p = play, s = p.s;
    const dt = p.lastNow ? clamp((now - p.lastNow) / 1000, 0.004, 0.05) : 1 / 60;
    p.lastNow = now;
    if (p.phase !== 'playing') return p.t;
    const dur = s.video.duration;
    const el = p.dir > 0 ? s.video : s.rev;
    // Chrome refreshes a playing video's currentTime only every other
    // display frame, so the scroll (and the host's captions on it) moved in
    // 30Hz jerks while the picture itself ran smooth. Between refreshes the
    // clock is carried on at the playback rate, never more than a frame
    // ahead of the last real reading.
    const raw = el.currentTime;
    if (p.dbg && !p.dbg.moved && raw !== p.dbg.raw0) p.dbg.moved = Math.round(now - stepAskedAt);
    if (raw !== p.raw) { p.raw = raw; p.est = raw; }
    else if (!el.paused) p.est = Math.min(p.est + el.playbackRate * dt, raw + el.playbackRate / FPS);
    const t = p.dir > 0 ? p.est : dur - p.est;
    p.t = clamp(t, 0, dur);
    const end = totalW * vh;
    s.cur = s.target = p.t / dur;
    cutTo(s.cur * end);
    const rem = p.dir > 0 ? p.tT - p.t : p.t - p.tT;
    const r = el.playbackRate;
    // Lands when the next frame would carry it past the stop.
    if (rem <= r * dt * 0.6 || (p.dir > 0 && el.ended) || (p.dir < 0 && el.ended)) { finishPlay(); return play ? play.t : clamp(s.cur, 0, 0.999) * dur; }
    // Trapezoid: ramp in over STEP_RAMP_S, cruise at `speed`, brake so it
    // would come to rest right on the stop (decelerating at speed/STEP_RAMP_S).
    const e = (now - p.startNow) / 1000;
    const up = p.ramp ? p.speed * Math.min(1, RATE_MIN + (1 - RATE_MIN) * e / STEP_RAMP_S) : p.speed;
    const brake = Math.sqrt(2 * p.speed * Math.max(0, rem) / STEP_RAMP_S);
    const want = quantRate(Math.min(p.speed, up, brake));
    if (Math.abs(want - r) > 1e-3) el.playbackRate = want;
    return p.t;
  }
  function finishPlay() {
    const p = play;
    if (!p) return;
    play = null;
    stopPlayback(p);
    const s = p.s;
    const end = totalW * vh;
    s.cur = s.target = clamp(p.targetY / end);
    const f = frameFor(s, clamp(s.cur, 0, 0.999) * s.video.duration);
    // The forward clip lands on the stop's exact frame. Back from a reversed
    // run it shows that frame first, and only then does the reversed clip
    // step aside, so the hand-over never shows anything in between.
    if (f !== s.reqFrame || s.video.seeking) {
      if (s.rev && s.rev.classList.contains('is-on')) onceSeeked(s.video, () => { if (!play) showRev(s, false); }, 400);
      seekFrame(s, f);
    } else showRev(s, false);
    cutTo(p.targetY);
    clearTimeout(stepTimer); stepTimer = null;
    stepping = false;
    // Ready for a swipe back from this stop. A beat later, so the forward
    // clip's landing seek has the decoder first.
    setTimeout(() => armRev(s), 150);
  }
  // Stops a played step where it is and leaves the forward clip in charge,
  // for the scrub (or a skip / fly-to-end) to carry on from there.
  function abortPlay() {
    const p = play;
    if (!p) return;
    play = null;
    stopPlayback(p);
    const s = p.s;
    s.cur = s.target = p.t / s.video.duration;
    const f = frameFor(s, clamp(s.cur, 0, 0.999) * s.video.duration);
    if (s.rev && s.rev.classList.contains('is-on')) onceSeeked(s.video, () => { if (!play) showRev(s, false); }, 400);
    seekFrame(s, f);
    s.revFrame = -1;
  }
  // play() refused (a browser that won't start muted video here): the same
  // step, scrubbed, from wherever the camera is.
  function scrubFallback(p) {
    abortPlay();
    const lenis = window.__lenis;
    const y = window.scrollY || window.pageYOffset;
    const d = Math.max(STEP_MIN_S, STEP_TRACK_S * Math.abs(p.targetY - y) / (totalW * vh) / p.speed + STEP_RAMP_S);
    clearTimeout(stepTimer);
    stepTimer = setTimeout(() => { stepping = false; stepTimer = null; }, d * 1000 + 80);
    if (lenis && lenis.scrollTo) lenis.scrollTo(p.targetY, { duration: d, easing: trapezoid(Math.min(STEP_RAMP_S / d, 0.5), Math.min(STEP_RAMP_S / d, 0.5)), force: true });
    else window.scrollTo({ top: p.targetY, behavior: 'smooth' });
  }
  // Matches the rest still's fade-out in the CSS (.sw-scene__rest).
  const REST_OUT_MS = 180;
  function hideRestStills() {
    let any = false;
    for (const seg of SEGMENTS) for (const r of seg.rests || []) {
      if (r.on) { r.on = false; r.img.classList.remove('is-on'); any = true; }
    }
    return any;
  }
  // ---- instant scrub (`config.instantScrub`): the wheel drives the flight
  // with no smoothing tail. Lenis' lerp and the clip's own easing (cur →
  // target in raf) each kept the camera drifting on for a beat after the
  // wheel stopped. Each wheel event instead glides at a constant speed to
  // where it points, over WHEEL_GLIDE_MS, and stops dead there: a mouse notch
  // still reads as motion rather than a jump, and nothing coasts past the
  // last input. Inside the flight only; below its end the page scrolls as usual. ----
  const INSTANT = !!config.instantScrub && !reduce;
  const WHEEL_GLIDE_MS = 70;
  let glideTo = null, glideY = 0, glideV = 0, glideT = 0, glideRaf = 0;
  function onInstantWheel(e) {
    if (gated || portalLocking || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const end = totalW * vh;
    const y = window.scrollY || window.pageYOffset;
    if (glideTo == null && y >= end - 1) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * vh : e.deltaY;
    if (glideTo == null) glideY = y;
    // A couple of px past the end at most, enough to fire the hand-off.
    glideTo = clamp((glideTo == null ? y : glideTo) + px, 0, end + 2);
    glideV = (glideTo - glideY) / WHEEL_GLIDE_MS;
    glideT = performance.now();
    if (!glideRaf) glideRaf = requestAnimationFrame(glide);
  }
  function glide(now) {
    glideRaf = 0;
    if (glideTo == null || portalLocking || disposed) { glideTo = null; return; }
    glideY += glideV * Math.max(0, now - glideT);
    glideT = now;
    if (glideV >= 0 ? glideY >= glideTo : glideY <= glideTo) glideY = glideTo;
    cutTo(glideY);
    if (glideY === glideTo) { glideTo = null; return; }
    glideRaf = requestAnimationFrame(glide);
  }
  function onStepWheel(e) {
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const dir = e.deltaY > 0 ? 1 : -1;
    const tail = dir < 0 && inTail();
    if (!tail && !stepActive()) return;
    // Capture + stopImmediatePropagation keeps the raw wheel from Lenis too.
    e.preventDefault(); e.stopImmediatePropagation();
    const now = performance.now();
    if (now - lastWheelT >= WHEEL_QUIET_MS) burstUsed = false;
    lastWheelT = now;
    if (burstUsed || Math.abs(e.deltaY) < 1) return;
    // The cut spends this burst; the next gesture steps back from there.
    if (tail) { burstUsed = true; cutTo(lastFrameY()); return; }
    if (stepping && !chaining(dir)) return;
    burstUsed = true;
    step(dir);
  }
  function onStepTouchStart(e) { touchY0 = e.touches.length === 1 ? e.touches[0].clientY : null; }
  // Lenis treats any touch event as native scroll taking over and stops its
  // running animation. So moves are kept from it while a step is flying, and
  // the swipe's own step starts only after its touchend has reached Lenis.
  // A swipe back from the top of the page below the flight. The wheel and
  // the keys cut straight back to the flight's last frame there (see inTail);
  // a swipe used to scroll the tail natively instead, so it took two swipes
  // that showed nothing before the flight came back.
  const tailBack = (e) => touchY0 != null && e.touches && e.touches.length === 1 && e.touches[0].clientY > touchY0 && inTail();
  function onStepTouchMove(e) {
    if (!stepActive()) {
      if (tailBack(e) && e.cancelable) e.preventDefault();
      return;
    }
    if (e.cancelable) e.preventDefault();
    if (stepping) e.stopImmediatePropagation();
  }
  function onStepTouchEnd(e) {
    if (touchY0 == null) return;
    const dy = touchY0 - e.changedTouches[0].clientY;
    touchY0 = null;
    if (dy <= -SWIPE_MIN_PX && inTail()) { cutTo(lastFrameY()); return; }
    if (!stepActive()) return;
    if (Math.abs(dy) >= SWIPE_MIN_PX) setTimeout(() => step(dy > 0 ? 1 : -1), 0);
  }
  function onStepKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    let dir = 0;
    if (e.key === 'ArrowDown' || e.key === 'PageDown' || ((e.key === ' ' || e.key === 'Spacebar') && !e.shiftKey)) dir = 1;
    else if (e.key === 'ArrowUp' || e.key === 'PageUp' || ((e.key === ' ' || e.key === 'Spacebar') && e.shiftKey)) dir = -1;
    if (!dir) return;
    const tail = dir < 0 && inTail();
    if (!tail && !stepActive()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (tail) cutTo(lastFrameY());
    else step(dir);
  }
  let vh = window.innerHeight, stageX = 0, totalW = 0, activeIndex = -1, ticking = false;
  // One-shot "portal" hand-off: instead of the real page underneath continuing to
  // reveal itself as the user keeps scrolling (which always reads as "scrolling",
  // no matter how the video itself fades), we briefly take over input the first
  // time the dive completes, play the zoom+dissolve to the end, then jump the
  // scroll position straight to the top of whatever follows — so it arrives
  // already in place rather than scrolling up into view. Fires once; scrolling
  // back up and returning later just reveals/hides the video normally.
  let doneWasActive = false, portalPlayed = false, portalLocking = false;
  let laidOutW = window.innerWidth;   // width the current layout was computed at (see onResize)
  let lastIsMobile = isMobile();      // tracked so layout() can catch a mobile/desktop crossing (see below)

  function layout() {
    vh = window.innerHeight;
    // Published for host overlays that convert the track's vh into pixels:
    // onResize below keeps this height while a phone's URL bar slides away,
    // so a live innerHeight would put their end point trackVh × the bar's
    // height past this one.
    window.__swVh = vh;
    laidOutW = window.innerWidth;
    stageX = window.innerWidth > 860 ? 4 : 0;
    // The still poster is picked once at mount time, but the video clip
    // re-picks its mobile/desktop variant live when it actually loads (see
    // loadClip) — a resize/rotation across the 860px boundary in between
    // (e.g. a tablet flipped from portrait to landscape) would otherwise
    // leave a scene showing a still and a video from mismatched variants.
    // Re-sync the poster here too, but only for scenes whose video hasn't
    // already taken over.
    const nowMobile = isMobile();
    if (nowMobile !== lastIsMobile) {
      lastIsMobile = nowMobile;
      SEGMENTS.forEach(s => {
        if (s.hasClip) return;
        const poster = (nowMobile && s.stillM) ? s.stillM : s.still;
        if (poster) s.img.src = poster;
      });
    }
    let off = 0;
    SEGMENTS.forEach(s => { s.start = off * vh; off += s.w; s.end = off * vh; });
    totalW = off;
    // Buffer after the last dive: enough for its crossfade + the sw-done
    // chrome/stage transition to actually finish before the real page
    // content's edge arrives, not a full extra viewport of dead, blank
    // scroll. (Was 0.25 — a normal scroll gesture crossed that faster than
    // the chrome's .4s fade could complete, so headers overlapped. Now 0.7
    // to cover the stage's slower .6s zoom+dissolve hand-off too.)
    track.style.height = (totalW * vh + Math.max(CROSSFADE, 0.7) * vh) + 'px';
    read();
  }

  function jumpTo(i) {
    const seg = SECTIONS[i]._seg;
    window.scrollTo({ top: seg.start + (seg.end - seg.start) * 0.5, behavior: reduce ? 'auto' : 'smooth' });
  }

  // Flies the rest of the track in one go and lets the portal hand-off take
  // over at the end: for a "contact" CTA whose form sits beneath the flight,
  // which a hash link can't reach while the host keeps it pinned behind the
  // stage. A shortcut rather than the tour, so it's quick: FLY_END_MAX_S for
  // the whole track, proportionally less for what's left of it. Returns false
  // when there's nothing to fly (already past the end, mid hand-off, reduced
  // motion), so the caller can fall back to the plain link.
  const FLY_END_MAX_S = 2.4;
  function flyToEnd() {
    const y = window.scrollY || window.pageYOffset;
    const end = totalW * vh;
    if (reduce || portalLocking || y >= end - 1) return false;
    abortPlay();
    const dur = Math.max(0.8, FLY_END_MAX_S * (end - y) / end);
    // Borrows the step lock: wheel steps, idle-snap and rest stills all stand
    // aside while it flies.
    stepping = true;
    clearTimeout(idleTimer);
    clearTimeout(stepTimer);
    stepTimer = setTimeout(() => { stepping = false; stepTimer = null; }, dur * 1000 + 80);
    // A couple of px past the end, so rounding can't leave it a hair short of
    // the threshold that fires the hand-off (the track is padded past it).
    const targetY = end + 2;
    const lenis = window.__lenis;
    if (lenis && lenis.scrollTo) lenis.scrollTo(targetY, { duration: dur, easing: easeInOutSine, force: true });
    else window.scrollTo({ top: targetY, behavior: 'smooth' });
    return true;
  }

  // The skip button: no flight at all. Cuts to the end and plays the hand-off
  // from wherever the camera is (the stage's zoom + dissolve covers the cut),
  // so the page below is revealed at once, even while the clip is still
  // downloading. Resolves once that page is in flow with scroll at its top,
  // for the host to carry on from there; null if a hand-off is already running.
  function skipToEnd() {
    if (portalLocking || disposed) return null;
    if (gated) openGate();
    clearTimeout(idleTimer);
    clearTimeout(stepTimer); stepTimer = null; stepping = false;
    abortPlay();
    hideRestStills();
    return new Promise(resolve => {
      // Two frames: PortalReveal unpins on a React render of its own.
      const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      if (portalPlayed) { cutTo(contentTopY()); settle(); return; }
      window.addEventListener('sw:portal-done', settle, { once: true });
      cutTo(totalW * vh + 2);
      playPortalTransition();
    });
  }

  function loadClip(s) {
    // Under prefers-reduced-motion we never load the clips at all — the stills stay up
    // and simply cross-dissolve as you scroll. No scrubbed video motion, no decode cost.
    if (reduce || s.loading || !s.clip) return;
    s.loading = true;
    // Serve the lighter mobile encode on phones when one was provided.
    const url = (wantsMobileClip() && s.clipM) ? s.clipM : s.clip;
    if (STREAM) { attachVideo(s, url, 'canplay'); return; }
    fetch(url).then(r => r.ok ? readBlob(r, s === gateSeg ? onGateProgress : null) : Promise.reject(new Error('404')))
      .then(blob => {
        const objectUrl = URL.createObjectURL(blob);
        objectUrls.push(objectUrl);
        attachVideo(s, objectUrl, 'loadedmetadata');
        // The reversed copy for played steps back, in the same variant.
        loadRev(s, url === s.clipM ? s.clipRM : (url === s.clip ? s.clipR : null));
      }).catch(() => { s.loading = false; if (s === gateSeg) openGate(); });
  }

  // Downloaded after the forward clip (which the gate waits on), so it never
  // slows the page's opening. Until it's in, steps back are scrubbed.
  function loadRev(s, url) {
    if (!PLAY_STEPS || !url || s.revLoading) return;
    s.revLoading = true;
    fetch(url).then(r => r.ok ? r.blob() : Promise.reject(new Error('404'))).then(blob => {
      if (disposed) return;
      const objectUrl = URL.createObjectURL(blob);
      objectUrls.push(objectUrl);
      const v = document.createElement('video');
      v.className = 'sw-scene__video sw-scene__video--rev';
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
      v.src = objectUrl;
      v.addEventListener('loadeddata', () => {
        if (!v.__swPlay) { try { v.pause(); } catch (e) {} }
        if (userReady) primeVideo(v);
        // Only a true mirror of the forward clip: same length to the frame.
        const fwd = s.video && s.video.duration;
        if (fwd && Math.abs(v.duration - fwd) < 0.5 / FPS) { s.revReady = true; armRev(s, true); }
      }, { once: true });
      s.el.appendChild(v); s.rev = v;
    }).catch(() => {});
  }

  // `gateOn` is the media event that lets scroll in. A Blob is already fully
  // local, so metadata is enough; a streamed clip waits for `canplay`, when
  // the frames at the start can actually render.
  function attachVideo(s, src, gateOn) {
    const v = document.createElement('video');
    v.className = 'sw-scene__video';
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.setAttribute('muted', ''); v.setAttribute('playsinline', '');
    v.src = src;
    v.addEventListener('loadedmetadata', () => { s.ready = true; read(); });
    v.addEventListener(gateOn, () => { if (s === gateSeg) openGate(); }, { once: true });
    if (STREAM) v.addEventListener('error', () => { if (s === gateSeg) openGate(); }, { once: true });
    // Reveal the video (hide the still poster) only once a real frame has
    // painted — on iOS a seeked-but-never-played muted video stays blank, so
    // hiding the still on metadata alone would flash an empty scene.
    v.addEventListener('seeked', () => { s.el.classList.add('has-clip'); }, { once: true });
    v.addEventListener('loadeddata', () => { try { v.pause(); } catch (e) {} if (userReady) primeVideo(v); });
    s.el.appendChild(v); s.video = v; s.hasClip = true;
  }

  // Reads a fetch Response into a Blob, reporting 0..1 progress along the way
  // when the server sent a Content-Length (otherwise it just waits for it all).
  function readBlob(r, onProgress) {
    const total = Number(r.headers.get('content-length')) || 0;
    if (!onProgress || !total || !r.body) return r.blob();
    const type = r.headers.get('content-type') || 'video/mp4';
    const reader = r.body.getReader();
    const chunks = [];
    let got = 0;
    const pump = () => reader.read().then(({ done, value }) => {
      if (done) return new Blob(chunks, { type });
      chunks.push(value); got += value.length; onProgress(got / total);
      return pump();
    });
    return pump();
  }

  function read() {
    const y = window.scrollY || window.pageYOffset;
    const fade = CROSSFADE * vh;
    let ci = 0;
    for (let i = 0; i < NSEG; i++) if (y >= SEGMENTS[i].start) ci = i;

    for (let i = 0; i < NSEG; i++) {
      const s = SEGMENTS[i];
      if (y > s.start - 1.6 * vh && y < s.end + 1.6 * vh) loadClip(s);
      const local = clamp((y - s.start) / Math.max(s.end - s.start, 1e-6), 0, 1);
      s.target = s.linger ? lingerEase(local, s.linger) : local;
      let outside = 0;
      if (y < s.start) outside = s.start - y; else if (y > s.end) outside = y - s.end;
      const op = smooth(1 - outside / fade);
      css(s.el, 'opacity', op.toFixed(3)); s.visible = op > 0.001;
      css(s.el, 'zIndex', (i === ci) ? '120' : String(100 + Math.round(op * 10)));
      if (!s.hasClip || !s.ready) {
        // A still standing in for a clip IS that clip's first frame — left
        // untransformed so the video takes over without a jump. Only clip-less
        // stills (reduced motion) keep the shift and slow push-in.
        if (s.clip && !reduce) css(s.img, 'transform', 'none');
        else {
          const sc = reduce ? 1 : 1.03 + local * 0.14;
          css(s.img, 'transform', `translateX(${stageX - 2}vw) scale(${sc.toFixed(3)})`);
        }
      }
    }

    for (let i = 0; i < N; i++) {
      const seg = SECTIONS[i]._seg;
      // Math.max(...,1e-6) guards a misconfigured zero-length section (scroll: 0)
      // from dividing by zero and producing NaN, which would silently zero out
      // that section's copy opacity for the rest of the page's life.
      const pr = clamp((y - seg.start) / Math.max(seg.end - seg.start, 1e-6), 0, 1);
      const before = y < seg.start, after = y > seg.end;
      let cop;
      if (i === 0) cop = after ? 0 : smooth(1 - pr / 0.62);            // greets on landing
      else if (i === N - 1) cop = before ? 0 : smooth(pr / 0.4);       // holds CTA at the end
      else cop = (before || after) ? 0 : smooth(1 - Math.abs(pr - 0.5) / 0.5);
      const c = copies[i];
      // A section without copy of its own (the host renders the captions)
      // has nothing to fade: skip the per-frame writes.
      if (c.__empty) continue;
      css(c, 'opacity', cop.toFixed(3));
      css(c, 'transform', reduce ? 'none' : `translateY(${((0.5 - pr) * 4).toFixed(2)}vh)`);
      css(c, 'pointerEvents', cop > 0.5 ? 'auto' : 'none');
    }

    const cur = SEGMENTS[ci];
    const near = clamp(cur.kind === 'dive' ? cur.si
      : (((y - cur.start) / (cur.end - cur.start)) > 0.5 ? cur.si + 1 : cur.si), 0, N - 1);
    if (near !== activeIndex) {
      activeIndex = near;
      dots.forEach((d, k) => d.classList.toggle('is-active', k === near));
      // Real navLinks aren't tied to a dive section, so "active" highlighting
      // (meant for jump-to-section buttons) doesn't apply to them.
      if (!navLinks) nav.querySelectorAll('.sw-nav__item').forEach((n, k) => n.classList.toggle('is-active', k === near));
      container.style.setProperty('--sw-accent', SECTIONS[near].accent || '');
    }
    // Once the last dive has fully played out, this instance is done being the
    // page's chrome (topbar/route/scrollbar/sky) — hide those fixed overlays so
    // whatever real page content follows in the flow (e.g. the site's own header)
    // isn't fought over or covered. Scrolling back up un-hides them symmetrically.
    const isDoneNow = y >= totalW * vh;
    if (!portalLocking) {
      if (isDoneNow && !doneWasActive && !reduce) playPortalTransition();
      else container.classList.toggle('sw-done', isDoneNow);
    }
    doneWasActive = isDoneNow;
    css(scrollbarFill, 'transform', `scaleX(${clamp(y / (totalW * vh)).toFixed(4)})`);
    css(hint, 'opacity', clamp(1 - y / (0.5 * vh)).toFixed(3));
    if (particles && particles.firstChild) css(particles, 'transform', `translate3d(0, ${(-y * 0.05).toFixed(1)}px, 0)`);
    ticking = false;
  }

  // ---- frame-exact seeking: a seek only matters when it lands on a
  // DIFFERENT frame of the clip (`config.fps`, the clip's own frame rate).
  // The old loop seeked whenever the time moved by a few ms, so at 60Hz it
  // asked the decoder for ~2.4 seeks per real frame change (measured: 520
  // seeks for 219 frames over three steps), each re-decoding the picture
  // already on screen. On a desktop GPU that's spare work; on a phone decoder
  // it's the difference between keeping up and falling behind. Now a seek
  // goes out once per frame change, aimed at the frame's middle so rounding
  // can't land it on a neighbour. Deliberately NOT chained off `seeked`:
  // seeking again before the new frame has painted threw it away unseen
  // (tried, measured worse on a fast drag). ----
  const FPS = config.fps || 24;
  function frameFor(s, t) {
    const last = Math.max(0, Math.round((s.video.duration || 0) * FPS) - 1);
    return Math.min(last, Math.max(0, Math.floor(t * FPS + 1e-4)));
  }
  function seekFrame(s, f) {
    s.reqFrame = f;
    try { s.video.currentTime = (f + 0.5) / FPS; } catch (e) {}
  }

  let lastRafT = 0;
  function raf() {
    // Screen refresh rate for backSpeed('frame'): the last 30 frame gaps.
    const nowT = performance.now();
    if (lastRafT && nowT - lastRafT < 100) { rafGaps.push(nowT - lastRafT); if (rafGaps.length > 30) rafGaps.shift(); }
    lastRafT = nowT;
    if (disposed) return;
    // Lenis is created by a sibling effect that runs after this mount, so the
    // gate can't stop it up front — catch it here the first frame it exists.
    if (gated && window.__lenis && !gateStoppedLenis) { window.__lenis.stop(); gateStoppedLenis = true; }
    for (let i = 0; i < NSEG; i++) {
      const s = SEGMENTS[i];
      if (!s.hasClip || !s.ready || !s.video) continue;
      // Never queue a seek while the decoder is still resolving the last one.
      // cur holds still meanwhile, so a busy decoder slows the camera for a
      // beat instead of skipping frames (measured: letting cur run on doubled
      // the skipped frames on a fast drag).
      // A played step drives itself (and the scroll) from the clip's time.
      const stepPlaying = play && play.s === s;
      if (!stepPlaying && s.video.seeking) continue;
      if (!stepPlaying && !s.visible && Math.abs(s.cur - s.target) < 0.002) continue;
      const dur = s.video.duration || 1;
      // While autoplay runs the clip plays itself and scroll follows it, so
      // it's never seeked here (that would fight the playback); its time
      // still drives the crop below.
      const playingSelf = autoplaying && s === gateSeg;
      let t;
      if (stepPlaying) t = tickPlay(performance.now());
      else {
        // A step's own easing already shapes the motion; easing again on top
        // would drag a slow-motion tail past every stop.
        s.cur += (s.target - s.cur) * (reduce || stepping || INSTANT ? 1 : 0.18);
        if (playingSelf) { s.cur = s.video.currentTime / dur; s.reqFrame = -1; }
        t = playingSelf ? s.video.currentTime : clamp(s.cur, 0, 0.999) * dur;
      }
      if (!playingSelf && !stepPlaying) {
        const f = frameFor(s, t);
        if (f !== s.reqFrame) seekFrame(s, f);
      }
      if (s.zoomBeats.length) {
        const z = zoomForTime(s.zoomBeats, t);
        const zt = z > 1.001 ? `scale(${z.toFixed(4)})` : '';
        css(s.video, 'transformOrigin', '50% 0%');
        css(s.video, 'transform', zt);
        if (s.rev) css(s.rev, 'transform', zt);
      }
      if (s.rests.length) {
        // Only once the flight has fully settled: never mid-step, and never
        // while the clip is still easing onto the frame.
        const settled = !stepping && Math.abs(s.cur - s.target) < 0.0015;
        for (const r of s.rests) {
          const on = settled && Math.abs(t - r.t) < r.window && r.img.complete && r.img.naturalWidth > 0;
          if (on !== r.on) {
            r.on = on;
            r.img.classList.toggle('is-on', on);
          }
          // Same crop as the video under it, or the swap would visibly jump.
          css(r.img, 'transform', s.video.style.transform);
        }
      }
    }
    requestAnimationFrame(raf);
  }

  // iOS needs a user gesture before a muted video will decode/paint reliably. On the
  // first touch we prime every loaded clip (muted play→pause) so the first seek is
  // instant instead of showing a blank frame. `userReady` also makes freshly-loaded
  // clips prime themselves (see loadClip).
  let userReady = false;
  function primeVideo(v) {
    // Priming ends in pause(), which would stop an autoplaying flight.
    // A played step already running on it needs no priming, and the
    // priming's pause() would stop it.
    if (!isMobile() || !v || autoplaying || v.__swPlay) return;
    try { const p = v.play(); if (p && p.then) p.then(() => { if (!v.__swPlay) { try { v.pause(); } catch (e) {} } }).catch(() => {}); }
    catch (e) {}
  }
  function onFirstGesture() {
    if (userReady) return;
    userReady = true;
    SEGMENTS.forEach(s => { primeVideo(s.video); primeVideo(s.rev); });
  }
  window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
  window.addEventListener('touchstart', onFirstGesture, { once: true, passive: true });

  // ---- portal hand-off: block input, let the .sw-done zoom+dissolve play out on
  // its own timeline, then snap scroll straight to the top of what follows ----
  function blockInput(e) { e.preventDefault(); e.stopPropagation(); }
  // Only the keys that would actually scroll — a plain keydown blocker would
  // also swallow Tab, Escape, and typing into any focused field elsewhere on
  // the page for the whole lock duration.
  const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar']);
  function blockScrollKeys(e) { if (SCROLL_KEYS.has(e.key)) { e.preventDefault(); e.stopPropagation(); } }
  function lockInput() {
    window.addEventListener('wheel', blockInput, { passive: false, capture: true });
    window.addEventListener('touchmove', blockInput, { passive: false, capture: true });
    window.addEventListener('keydown', blockScrollKeys, { capture: true });
    const lenis = window.__lenis;
    if (lenis) lenis.stop();
  }
  function unlockInput() {
    window.removeEventListener('wheel', blockInput, { capture: true });
    window.removeEventListener('touchmove', blockInput, { capture: true });
    window.removeEventListener('keydown', blockScrollKeys, { capture: true });
    const lenis = window.__lenis;
    if (lenis) lenis.start();
  }
  // Where the page below the flight starts: past the track and its padding.
  function contentTopY() { return (totalW + Math.max(CROSSFADE, 0.7)) * vh; }
  function playPortalTransition() {
    if (portalLocking || portalPlayed) return;
    portalLocking = true;
    portalPlayed = true;
    container.classList.add('sw-done');
    // SeeWingsCues (the eyebrow/title/CTA text overlay) is a separate React
    // component driven purely by its own scroll-position math — it has no
    // idea this lock exists. Tell it to drop out in step with the stage's
    // own zoom+dissolve instead of sitting frozen at whatever cue happened
    // to be visible the instant scroll got locked.
    window.dispatchEvent(new CustomEvent('sw:portal'));
    lockInput();
    // Matches the .sw-stage zoom+dissolve duration (.6s) plus a small margin so
    // the jump never lands before the animation has actually finished painting.
    portalTimeout = setTimeout(() => {
      portalTimeout = null;
      // Hosts that park content behind the stage (PortalReveal) unpin it on
      // this event, synchronously, before the jump below. Content and scroll
      // then move in the same task, so no frame paints one without the other —
      // with a second timer of their own, the page could paint unpinned while
      // the scroll still sat at the threshold, ~a viewport short of the target.
      window.dispatchEvent(new CustomEvent('sw:portal-done'));
      const targetY = contentTopY();
      const lenis = window.__lenis;
      if (lenis) {
        lenis.scrollTo(targetY, { immediate: true, force: true });
      } else {
        const prev = document.documentElement.style.scrollBehavior;
        document.documentElement.style.scrollBehavior = 'auto';
        window.scrollTo(0, targetY);
        document.documentElement.style.scrollBehavior = prev;
      }
      unlockInput();
      portalLocking = false;
    }, 700);
  }

  // ---- first-frame gate: the page opens on the first clip's opening frame
  // (its still) and scroll stays shut until that clip has downloaded and can
  // seek. Scrolling earlier only pushed the still around while the 1080p blob
  // was still arriving, then snapped to the video wherever the scroll had got
  // to. Opens on loadedmetadata, on a failed fetch (the still then carries the
  // page as before), or after GATE_MAX_MS as a last resort on a dead network. ----
  const GATE_MAX_MS = 25000;
  let gated = false, gateTimer = null, gateStoppedLenis = false;
  function gateBlock(e) { e.preventDefault(); e.stopImmediatePropagation(); }
  function gateKeys(e) { if (SCROLL_KEYS.has(e.key)) gateBlock(e); }
  function onGateProgress(p) {
    if (!gated) return;
    hintFill.style.transform = `scaleX(${clamp(p).toFixed(3)})`;
    hintText.textContent = `${config.loadingHint || 'loading'} ${Math.round(clamp(p) * 100)}%`;
  }
  function closeGate() {
    if (!gateSeg) return;
    gated = true;
    container.classList.add('sw-loading');
    hintText.textContent = config.loadingHint || 'loading';
    // overflow:hidden also stops scrollbar drags, which no input listener can.
    // Capture + stopImmediatePropagation keeps the wheel from Lenis too, whose
    // own window listener would otherwise still scroll programmatically.
    document.documentElement.style.overflow = 'hidden';
    window.addEventListener('wheel', gateBlock, { passive: false, capture: true });
    window.addEventListener('touchmove', gateBlock, { passive: false, capture: true });
    window.addEventListener('keydown', gateKeys, { capture: true });
    gateTimer = setTimeout(openGate, GATE_MAX_MS);
  }
  // ---- autoplay (`config.autoplay`): the flight plays itself once, start to
  // end, as plain video playback (smoother than scrubbing: the decoder runs
  // forward instead of seeking every frame). Input stays locked while it
  // plays, and the scroll position follows the clip, so everything keyed to
  // scroll (the host's captions, the logo, the progress bar) keeps in step.
  // At the end it scrolls past the flight, which fires the usual hand-off.
  // It holds on the opening frame first so the headline can be read. If the
  // clip can't play (not loaded, or the browser refuses), the page is just
  // left as a free scrub. Single-scene only: the clip's time is the track. ----
  const AUTOPLAY = !!config.autoplay && !reduce && NSEG === 1;
  const AUTOPLAY_HOLD_MS = config.autoplayHoldMs != null ? config.autoplayHoldMs : 2500;
  let autoplaying = false;
  function startAutoplay() {
    const v = gateSeg && gateSeg.video;
    if (!v || !gateSeg.ready) return;
    lockInput();
    setTimeout(() => {
      if (disposed) return;
      v.currentTime = 0;
      autoplaying = true;
      v.addEventListener('ended', finishAutoplay, { once: true });
      Promise.resolve(v.play()).catch(() => { autoplaying = false; unlockInput(); });
      requestAnimationFrame(followClip);
    }, AUTOPLAY_HOLD_MS);
  }
  function followClip() {
    if (!autoplaying || disposed) return;
    const v = gateSeg.video;
    cutTo(clamp(v.currentTime / (v.duration || 1)) * totalW * vh);
    requestAnimationFrame(followClip);
  }
  function finishAutoplay() {
    if (!autoplaying || disposed) return;
    autoplaying = false;
    unlockInput();
    // Past the end, so the hand-off takes over from here.
    cutTo(totalW * vh + 2);
  }

  function openGate() {
    if (!gated) return;
    gated = false;
    clearTimeout(gateTimer); gateTimer = null;
    window.removeEventListener('wheel', gateBlock, { capture: true });
    window.removeEventListener('touchmove', gateBlock, { capture: true });
    window.removeEventListener('keydown', gateKeys, { capture: true });
    document.documentElement.style.overflow = '';
    if (gateStoppedLenis && window.__lenis && !portalLocking) window.__lenis.start();
    gateStoppedLenis = false;
    container.classList.remove('sw-loading');
    hintText.textContent = config.hint || 'scroll';
    if (AUTOPLAY) startAutoplay();
  }

  // Particles are a per-frame cost we can't afford alongside video scrubbing on a phone.
  seedParticles(particles, reduceDecor || coarse);
  function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(read); } armIdleSnap(); }
  window.addEventListener('scroll', onScroll, { passive: true });
  if (STEP_ON) {
    window.addEventListener('wheel', onStepWheel, { passive: false, capture: true });
    window.addEventListener('touchstart', onStepTouchStart, { passive: true, capture: true });
    window.addEventListener('touchmove', onStepTouchMove, { passive: false, capture: true });
    window.addEventListener('touchend', onStepTouchEnd, { passive: true, capture: true });
    window.addEventListener('keydown', onStepKey, { capture: true });
  }
  if (INSTANT) window.addEventListener('wheel', onInstantWheel, { passive: false, capture: true });
  // Mobile browsers fire `resize` every time the URL bar slides in/out. Re-running
  // layout() there rebuilds the track height and yanks the scroll position, so on
  // touch we ignore height-only changes and only relayout when the width actually
  // changes (rotation still comes through orientationchange). layout() records the
  // width it laid out at.
  function onResize() {
    if (coarse && window.innerWidth === laidOutW) return;
    layout();
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', layout);
  window.addEventListener('load', layout);
  closeGate();
  layout();
  requestAnimationFrame(raf);

  function dispose() {
    if (disposed) return;
    openGate();
    if (play) { stopPlayback(play); play = null; }
    disposed = true;
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('scroll', onMenuScroll);
    document.removeEventListener('pointerdown', onMenuOutside);
    document.removeEventListener('keydown', onMenuKey);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', layout);
    window.removeEventListener('load', layout);
    window.removeEventListener('pointerdown', onFirstGesture);
    window.removeEventListener('touchstart', onFirstGesture);
    window.removeEventListener('wheel', blockInput, { capture: true });
    window.removeEventListener('touchmove', blockInput, { capture: true });
    window.removeEventListener('keydown', blockScrollKeys, { capture: true });
    if (portalTimeout) { clearTimeout(portalTimeout); portalTimeout = null; }
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (stepTimer) { clearTimeout(stepTimer); stepTimer = null; }
    if (revWarmTimer) clearInterval(revWarmTimer);
    if (dbgEl) dbgEl.remove();
    window.removeEventListener('wheel', onStepWheel, { capture: true });
    window.removeEventListener('wheel', onInstantWheel, { capture: true });
    if (glideRaf) { cancelAnimationFrame(glideRaf); glideRaf = 0; }
    window.removeEventListener('touchstart', onStepTouchStart, { capture: true });
    window.removeEventListener('touchmove', onStepTouchMove, { capture: true });
    window.removeEventListener('touchend', onStepTouchEnd, { capture: true });
    window.removeEventListener('keydown', onStepKey, { capture: true });
    // A streamed clip keeps fetching ranges until its src is dropped.
    if (STREAM) SEGMENTS.forEach(s => { if (s.video) { s.video.removeAttribute('src'); s.video.load(); } });
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
    objectUrls.length = 0;
    delete window.__swVh;
  }

  // ---- helpers ----
  // Writes an inline style only when it changes. read() and raf run on every
  // scroll frame, and rewriting unchanged values (~340 writes a second during
  // a step) kept invalidating the page's style on a phone's main thread.
  function css(n, prop, val) {
    const c = n.__swCss || (n.__swCss = {});
    if (c[prop] === val) return;
    c[prop] = val;
    n.style[prop] = val;
  }
  function el(tag, cls) { const n = document.createElement(tag); if (cls) n.className = cls; return n; }
  function pad(n) { return String(n).padStart(2, '0'); }
  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function ctaBtns(cta) {
    let h = '';
    if (cta.primary) h += `<a class="sw-btn sw-btn--primary" href="${esc(cta.primary.href || '#')}">${esc(cta.primary.label)}</a>`;
    if (cta.secondary) h += `<a class="sw-btn sw-btn--ghost" href="${esc(cta.secondary.href || '#')}">${esc(cta.secondary.label)}</a>`;
    return h;
  }

  // Resolves once the opening poster has decoded and can paint, so a host
  // that server-rendered its own copy of that frame knows when to drop it.
  const firstStill = SEGMENTS[0].img;
  const firstPainted = (firstStill.src ? firstStill.decode() : Promise.resolve()).catch(() => {});

  return { dispose, firstPainted, flyToEnd, skipToEnd };
}

function seedParticles(host, reduce) {
  if (!host || reduce) return;
  const kinds = ['dot', 'dot', 'ring'];
  const seeds = [7, 23, 41, 58, 71, 88, 12, 34, 52, 66, 83, 95, 18, 29, 47, 63, 77, 91, 5, 38, 55, 69, 82, 97];
  for (let k = 0; k < 20; k++) {
    const s = document.createElement('span');
    s.className = 'sw-pt sw-pt--' + kinds[k % kinds.length];
    s.style.left = seeds[k % seeds.length] + 'vw';
    s.style.top = ((seeds[(k * 3) % seeds.length] * 1.3) % 100) + 'vh';
    s.style.setProperty('--sw-sc', (0.5 + ((seeds[(k * 5) % seeds.length] % 60) / 60) * 1.1).toFixed(2));
    const dur = 14 + (seeds[(k * 7) % seeds.length] % 22);
    s.style.animationDuration = dur + 's';
    s.style.animationDelay = (-(seeds[(k * 2) % seeds.length] % dur)) + 's';
    host.appendChild(s);
  }
}

function injectCSS() {
  if (document.getElementById('sw-css')) return;
  const css = `
  .sw-root{--sw-bg:#F5EDE0;--sw-ink:#241d2b;--sw-ink-soft:#6a6072;--sw-accent:#8a7bb5;
    --sw-font-display:ui-rounded,"SF Pro Rounded","Segoe UI",system-ui,sans-serif;
    --sw-font-body:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,system-ui,sans-serif;
    color:var(--sw-ink);font-family:var(--sw-font-body);}
  html,body{margin:0;background:var(--sw-bg,#F5EDE0);overflow-x:clip;}
  .sw-sky{position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none;background:var(--sw-bg);}
  .sw-sky__grad{position:absolute;inset:-10%;background:linear-gradient(178deg,color-mix(in srgb,var(--sw-accent) 12%,var(--sw-bg)) 0%,var(--sw-bg) 55%,color-mix(in srgb,var(--sw-accent) 6%,var(--sw-bg)) 100%);}
  .sw-sky__glow{position:absolute;inset:0;background:radial-gradient(60% 42% at 74% 16%,color-mix(in srgb,var(--sw-accent) 22%,transparent),transparent 70%),radial-gradient(46% 34% at 50% 50%,color-mix(in srgb,#fff 45%,transparent),transparent 70%);}
  .sw-particles{position:absolute;inset:-6% -2%;will-change:transform;}
  .sw-pt{position:absolute;width:13px;height:13px;transform:scale(var(--sw-sc,1));opacity:0;animation:sw-drift linear infinite;}
  .sw-pt::before{content:"";position:absolute;inset:0;border-radius:50%;}
  .sw-pt--dot::before{background:radial-gradient(circle at 34% 30%,color-mix(in srgb,var(--sw-accent) 60%,#000),#000 82%);}
  .sw-pt--ring::before{background:transparent;border:2px solid color-mix(in srgb,var(--sw-accent) 55%,transparent);}
  @keyframes sw-drift{0%{opacity:0;transform:scale(var(--sw-sc)) translate(0,12vh) rotate(0)}12%{opacity:.5}88%{opacity:.45}100%{opacity:0;transform:scale(var(--sw-sc)) translate(4vw,-22vh) rotate(210deg)}}
  .sw-scrollbar{position:fixed;top:0;left:0;right:0;height:3px;z-index:60;background:color-mix(in srgb,var(--sw-accent) 14%,transparent);}
  .sw-scrollbar span{display:block;height:100%;width:100%;transform-origin:0 50%;transform:scaleX(0);background:var(--sw-accent);}
  /* A quiet bar: thin uppercase text links on a soft shade from the top
     edge (so they read over a bright frame), over a hairline divider. */
  .sw-topbar{position:fixed;top:0;left:0;right:0;z-index:50;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:clamp(14px,2.4vw,26px) clamp(18px,5vw,64px);background:linear-gradient(to bottom,rgba(5,32,26,.55),rgba(5,32,26,0));}
  .sw-topbar::after{content:"";position:absolute;left:clamp(18px,5vw,64px);right:clamp(18px,5vw,64px);bottom:0;height:1px;background:rgba(247,246,243,.14);pointer-events:none;}
  .sw-brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--sw-ink);}
  .sw-brand__mark{width:24px;height:28px;border-radius:7px 7px 10px 10px;background:linear-gradient(160deg,var(--sw-accent),color-mix(in srgb,var(--sw-accent) 60%,#000));box-shadow:0 6px 14px color-mix(in srgb,var(--sw-accent) 40%,transparent);}
  .sw-brand__name{font-family:var(--sw-font-display);font-weight:700;font-size:1.1rem;}
  /* Absolutely centered on .sw-topbar itself (which spans the full viewport
     width) rather than relying on flex space-between's middle gap — that
     only centers the nav when a same-width sibling sits on the opposite
     side, and now that the brand mark is omitted (the flying logo replaces
     it) there's nothing to balance the CTA against, so the nav drifted to
     the start edge instead of staying centered. */
  .sw-nav{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;gap:clamp(20px,2.8vw,40px);}
  .sw-nav__item{font:inherit;font-size:.94rem;letter-spacing:.12em;text-transform:uppercase;white-space:nowrap;text-decoration:none;color:rgba(247,246,243,.88) !important;border:0;background:transparent;cursor:pointer;padding:6px 0;text-shadow:0 1px 10px rgba(5,32,26,.55);transition:color .25s;}
  html[dir="rtl"] .sw-nav__item{letter-spacing:.02em;}
  .sw-nav__item:hover,.sw-nav__item.is-active{color:#FFBC7D !important;}
  /* margin-inline-start:auto pins it to the end of .sw-topbar (right in LTR,
     left in RTL) regardless of whether a brand mark sits at the other end —
     relying on justify-content:space-between broke once the brand mark was
     omitted, since a single flex child sits at the start by default. This
     also now matches where the real page's own Header puts its CTA, so
     there's no visual jump when the portal hand-off swaps one for the other. */
  .sw-topbar__end{margin-inline-start:auto;display:flex;align-items:center;gap:22px;}
  /* Pilled like .sw-nav__item (not plain text) — the topbar sits directly on
     the raw photo with no darkening overlay, so anything without its own
     background risks vanishing against light stone. */
  .sw-toplang{display:inline-flex;align-items:center;gap:7px;text-decoration:none;font-size:.875rem;letter-spacing:.08em;color:rgba(247,246,243,.88) !important;white-space:nowrap;text-shadow:0 1px 10px rgba(5,32,26,.55);}
  .sw-toplang b{font-weight:400;color:#FFBC7D;} .sw-toplang i{font-style:normal;opacity:.5;} .sw-toplang a{color:inherit !important;text-decoration:none;padding:6px 0;}
  .sw-toplang a:hover,a.sw-toplang:hover{color:#FFBC7D !important;}
  .sw-topphone{display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;font-size:.875rem;letter-spacing:.08em;color:rgba(247,246,243,.88) !important;height:38px;min-width:24px;padding:0;white-space:nowrap;text-shadow:0 1px 10px rgba(5,32,26,.55);transition:color .2s;}
  .sw-topphone svg{width:16px;height:16px;flex:none;}
  .sw-topphone span{display:none;}
  .sw-topphone:hover{color:#FFBC7D !important;}
  /* The number only where the centered pill nav leaves room beside it. */
  /* !important: these rules sit in @layer sw, which loses to the page's unlayered
     Tailwind base (svg{display:block}) unless marked important. */
  @media (min-width:1280px){.sw-topphone svg{display:none !important;} .sw-topphone span{display:inline;}}
  @media (max-width:860px){.sw-topphone{height:36px;min-width:30px;}}
  .sw-topmail{display:inline-flex;align-items:center;justify-content:center;text-decoration:none;color:rgba(247,246,243,.88) !important;width:24px;height:38px;filter:drop-shadow(0 1px 6px rgba(5,32,26,.6));transition:color .2s;}
  .sw-topmail svg{width:16px;height:16px;}
  .sw-topmail:hover{color:#FFBC7D !important;}
  @media (max-width:1099px){.sw-topmail{display:none;}}
  .sw-nav__mail{display:none;}
  @media (max-width:860px){.sw-topbar.is-menu-open .sw-nav__mail{display:block;margin-top:4px;padding-top:12px;border-top:1px solid color-mix(in srgb,#fff 12%,transparent);border-radius:0 0 10px 10px;font-size:.9rem;opacity:.9;text-align:start;}}
  .sw-topcta{display:none;text-decoration:none;font-size:.78rem;letter-spacing:.14em;text-transform:uppercase;color:#F7F6F3 !important;background:rgba(5,32,26,.35) !important;border:1px solid #B58238;padding:9px 12px;white-space:nowrap;transition:background .2s,color .2s;}
  .sw-topcta:hover{background:#B58238 !important;color:#05201A !important;}
  html[dir="rtl"] .sw-topcta{letter-spacing:.02em;font-size:.875rem;}
  @media (max-width:860px){.sw-topcta{display:inline-flex;}}
  /* Phone menu button, glass-pilled like .sw-toplang; three bars that fold
     into an X while the panel is open. Hidden until the ≤860px block. */
  .sw-menu{display:none;position:relative;flex:none;width:36px;height:36px;padding:0;cursor:pointer;color:#F7F6F3 !important;background:transparent !important;border:0;filter:drop-shadow(0 1px 6px rgba(5,32,26,.6));}
  .sw-menu i,.sw-menu i::before,.sw-menu i::after{position:absolute;width:16px;height:1.5px;border-radius:2px;background:currentColor;transition:transform .25s ease,background .2s;}
  .sw-menu i{left:50%;top:50%;margin:-.75px 0 0 -8px;}
  .sw-menu i::before,.sw-menu i::after{content:"";left:0;}
  .sw-menu i::before{top:-5px;} .sw-menu i::after{top:5px;}
  .sw-topbar.is-menu-open .sw-menu i{background:transparent;}
  .sw-topbar.is-menu-open .sw-menu i::before{transform:translateY(5px) rotate(45deg);}
  .sw-topbar.is-menu-open .sw-menu i::after{transform:translateY(-5px) rotate(-45deg);}
  @keyframes sw-menu-in{from{opacity:0;transform:translateY(-6px)}}
  /* Opaque: whatever the host pins behind the stage (PortalReveal parks the
     real page there) must never show through a scene whose poster hasn't
     painted yet. The hand-off fades the whole stage, background included. */
  .sw-stage{position:fixed;inset:0;z-index:10;pointer-events:none;background:var(--sw-bg);}
  .sw-scene{position:absolute;inset:0;opacity:0;overflow:hidden;will-change:opacity;}
  .sw-scene__video,.sw-scene__still,.sw-scene__rest{position:absolute !important;inset:0 !important;width:100% !important;height:100% !important;max-width:none !important;object-fit:cover !important;object-position:center 42%;}
  .sw-scene__still{will-change:transform;transition:opacity .5s ease;} .sw-scene.has-clip .sw-scene__still{opacity:0;} .sw-scene__video{z-index:1;} .sw-scene__video--rev{transform-origin:50% 0%;opacity:0;pointer-events:none;} .sw-scene__video--rev.is-on{opacity:1;}
  /* Rest still: an opacity fade only, over the same frame of the clip, so it
     reads as the motion blur clearing once the camera stops. It used to also
     zoom in from 98.8% and unblur from 6px over 1.3s: a picture breathing
     while the camera stood still, which read as a swap. It leaves in 0.18s,
     and a step waits that long before moving (see step()), so the still and
     the moving clip are never on screen together. */
  .sw-scene__rest{transform-origin:50% 0%;z-index:2;opacity:0;pointer-events:none;transition:opacity .18s linear;}
  .sw-scene__rest.is-on{opacity:1;transition:opacity .5s cubic-bezier(.22,.61,.36,1);}
  /* Chrome eases in over the opening frame instead of popping on at mount:
     the topbar, hint, scrollbar and especially the copylayer's side gradient
     appeared in a single frame and read as the screen suddenly going green
     at the edges. backwards (not both) so once it's done, the .sw-done fade
     and the hint's inline opacity take over again untouched. */
  @keyframes sw-in{from{opacity:0}to{opacity:1}}
  .sw-topbar,.sw-scrollbar,.sw-hint,.sw-route{animation:sw-in .9s ease-out .25s backwards;}
  .sw-copylayer::before{animation:sw-in 1.8s ease-out .4s backwards;}
  .sw-copylayer{position:fixed;inset:0;z-index:20;pointer-events:none;}
  /* Wide and dark enough to reach past the end of a caption's longest line:
     the thin, single-weight display face washes out wherever the shade fades. */
  .sw-copylayer::before{content:"";position:absolute;inset-block:0;inset-inline-start:0;width:min(66vw,880px);background:linear-gradient(90deg,var(--sw-bg) 0%,color-mix(in srgb,var(--sw-bg) 86%,transparent) 42%,color-mix(in srgb,var(--sw-bg) 55%,transparent) 70%,transparent 100%);}
  .sw-copylayer:dir(rtl)::before{background:linear-gradient(270deg,var(--sw-bg) 0%,color-mix(in srgb,var(--sw-bg) 86%,transparent) 42%,color-mix(in srgb,var(--sw-bg) 55%,transparent) 70%,transparent 100%);}
  .sw-copy{position:absolute;inset-inline-start:clamp(18px,5vw,64px);top:50%;transform:translateY(-50%);width:min(42vw,460px);opacity:0;will-change:opacity,transform;}
  /* direction:ltr keeps "01 / 03" in numeric order — without it, an RTL page
     (Hebrew) reorders the digit/slash runs and it reads back to front. */
  .sw-copy__num{font-family:ui-monospace,Menlo,monospace;font-size:.74rem;letter-spacing:.12em;color:var(--sw-ink-soft);direction:ltr;unicode-bidi:isolate;display:inline-block;}
  .sw-copy__eyebrow{display:block;margin-top:18px;font-family:var(--sw-font-display);font-weight:700;font-size:.8rem;letter-spacing:.16em;text-transform:uppercase;color:var(--sw-accent);}
  .sw-copy__title{font-family:var(--sw-font-display);font-weight:700;color:var(--sw-ink);font-size:clamp(2rem,4.4vw,3.5rem);line-height:1.03;margin:12px 0 0;letter-spacing:-.01em;text-shadow:0 2px 20px color-mix(in srgb,var(--sw-bg) 70%,transparent);}
  .sw-copy__body{margin-top:18px;font-size:clamp(1rem,1.25vw,1.14rem);line-height:1.55;color:color-mix(in srgb,var(--sw-ink) 78%,var(--sw-ink-soft));max-width:40ch;text-shadow:0 1px 12px color-mix(in srgb,var(--sw-bg) 90%,transparent);}
  .sw-copy__tags{list-style:none;display:flex;flex-wrap:wrap;gap:8px;margin:24px 0 0;padding:0;}
  .sw-copy__tags li{font-size:.82rem;font-weight:600;color:color-mix(in srgb,var(--sw-accent) 70%,#000);padding:7px 14px;border-radius:999px;background:color-mix(in srgb,var(--sw-accent) 14%,#fff);border:1px solid color-mix(in srgb,var(--sw-accent) 30%,transparent);}
  .sw-copy__cta{display:flex;flex-wrap:wrap;gap:12px;margin-top:28px;pointer-events:auto;}
  .sw-btn{text-decoration:none;font-weight:600;font-size:.95rem;padding:13px 24px;border-radius:999px;transition:transform .2s;}
  .sw-btn--primary{color:var(--sw-bg) !important;background:var(--sw-accent) !important;} .sw-btn--primary:hover{transform:translateY(-2px);}
  .sw-btn--ghost{color:var(--sw-ink);border:1.5px solid color-mix(in srgb,var(--sw-ink) 25%,transparent);} .sw-btn--ghost:hover{transform:translateY(-2px);}
  /* inset-inline-end (not right) so the rail moves to the physical left in
     RTL instead of sitting on top of .sw-copy, which itself already mirrors
     there (see .sw-copy above). */
  .sw-route{position:fixed;inset-inline-end:clamp(14px,2.4vw,30px);top:50%;z-index:40;transform:translateY(-50%);display:flex;flex-direction:column;gap:22px;padding:18px 10px;}
  .sw-route::before{content:"";position:absolute;left:50%;top:22px;bottom:22px;width:2px;transform:translateX(-50%);background:var(--sw-accent);opacity:.28;}
  .sw-route__dot{position:relative;border:0;background:transparent;cursor:pointer;width:14px;height:14px;display:grid;place-items:center;}
  .sw-route__dot i{width:9px;height:9px;border-radius:50%;background:color-mix(in srgb,var(--sw-accent) 40%,transparent);transition:transform .3s,background .3s,box-shadow .3s;}
  .sw-route__dot:hover i{transform:scale(1.25);background:var(--sw-accent);}
  .sw-route__dot.is-active i{background:var(--sw-accent);transform:scale(1.4);box-shadow:0 0 0 5px color-mix(in srgb,var(--sw-accent) 22%,transparent);}
  .sw-route__label{position:absolute;inset-inline-end:24px;top:50%;transform:translateY(-50%) translateX(6px);white-space:nowrap;font-size:.78rem;font-weight:600;color:var(--sw-bg) !important;background:color-mix(in srgb,#fff 85%,transparent);backdrop-filter:blur(6px);padding:5px 11px;border-radius:999px;opacity:0;pointer-events:none;transition:opacity .25s,transform .25s;border:1px solid color-mix(in srgb,var(--sw-accent) 14%,transparent);}
  .sw-route__label:dir(rtl){transform:translateY(-50%) translateX(-6px);}
  .sw-route__dot:hover .sw-route__label:dir(rtl),.sw-route__dot:focus-visible .sw-route__label:dir(rtl),.sw-route__dot.is-active .sw-route__label:dir(rtl){transform:translateY(-50%) translateX(0);}
  .sw-route__dot:hover .sw-route__label,.sw-route__dot:focus-visible .sw-route__label,.sw-route__dot.is-active .sw-route__label{opacity:1;transform:translateY(-50%) translateX(0);}
  .sw-hint{position:fixed;left:50%;bottom:26px;z-index:30;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:10px;font-size:.875rem;letter-spacing:.14em;white-space:nowrap;text-transform:uppercase;color:var(--sw-ink-soft);transition:opacity .3s;}
  .sw-hint i{width:22px;height:34px;border-radius:12px;border:2px solid color-mix(in srgb,var(--sw-ink) 28%,transparent);position:relative;}
  .sw-hint i::after{content:"";position:absolute;left:50%;top:7px;width:4px;height:7px;border-radius:2px;background:var(--sw-accent);transform:translateX(-50%);animation:sw-wheel 1.7s ease-in-out infinite;}
  @keyframes sw-wheel{0%{opacity:0;top:6px}40%{opacity:1}100%{opacity:0;top:17px}}
  .sw-hint__bar{display:none;width:140px;height:2px;border-radius:2px;overflow:hidden;background:color-mix(in srgb,var(--sw-ink) 22%,transparent);}
  .sw-hint__bar span{display:block;width:100%;height:100%;transform-origin:0 50%;transform:scaleX(0);background:var(--sw-accent);transition:transform .2s linear;}
  .sw-hint__bar span:dir(rtl){transform-origin:100% 50%;}
  .sw-root.sw-loading .sw-hint__bar{display:block;} .sw-root.sw-loading .sw-hint i{display:none;}
  /* The track is the only thing occupying the flight's scroll column in normal
     flow, so it also has to PAINT that column. The host page's own <body> may
     legitimately carry a light background for its other pages (this site sets
     bg-neutral-bg), and once .sw-done fades .sw-sky out at the hand-off, that
     light body showed through the strip of track still on screen — a pale band
     above the real content for the length of the tail buffer. Painting the
     track itself with the scene background closes that gap for good. */
  .sw-track{position:relative;z-index:1;width:100%;pointer-events:none;background:var(--sw-bg);}
  @media (max-width:860px){
    .sw-nav{display:none;}
    .sw-menu{display:block;}
    /* The menu's panel: a compact dark-glass card in the site's green and
       gold, hanging under the button at the topbar's end edge. */
    .sw-topbar.is-menu-open .sw-nav{display:flex;flex-direction:column;gap:0;top:calc(100% - 6px);left:auto;right:auto;inset-inline-end:clamp(18px,5vw,64px);transform:none;min-width:176px;padding:6px;border-radius:16px;background:color-mix(in srgb,var(--sw-bg) 84%,transparent);backdrop-filter:blur(14px);border:1px solid color-mix(in srgb,var(--sw-accent) 28%,transparent);box-shadow:0 14px 32px rgba(0,0,0,.28);animation:sw-menu-in .22s ease-out;}
    .sw-topbar.is-menu-open .sw-nav__item{color:#F7F6F3 !important;font-size:1rem;letter-spacing:normal;text-transform:none;text-shadow:none;padding:10px 14px;border-radius:10px;text-align:start;}
    .sw-topbar.is-menu-open .sw-nav__item:hover,.sw-topbar.is-menu-open .sw-nav__item:focus-visible{color:var(--sw-accent) !important;background:color-mix(in srgb,#fff 6%,transparent);}
    /* Tall enough to sit behind the captions, which SeeWingsCues centers
       vertically on phones too, not just the bottom of the screen. */
    .sw-copylayer::before,.sw-copylayer:dir(rtl)::before{width:100%;height:78%;top:auto;bottom:0;background:linear-gradient(0deg,color-mix(in srgb,var(--sw-bg) 90%,transparent) 0%,color-mix(in srgb,var(--sw-bg) 70%,transparent) 45%,color-mix(in srgb,var(--sw-bg) 30%,transparent) 75%,transparent 100%);}
    /* Anchor copy to the bottom, clear of the home indicator / collapsing URL bar.
       dvh + env() are progressive: browsers that lack them keep the vh fallback line. */
    .sw-copy{left:clamp(18px,5vw,64px);right:clamp(18px,5vw,64px);top:auto;bottom:clamp(64px,14vh,120px);transform:none;width:auto;max-width:560px;}
    .sw-copy{bottom:calc(clamp(56px,12dvh,110px) + env(safe-area-inset-bottom));}
    .sw-copy__title{font-size:clamp(1.9rem,7.5vw,2.7rem);}
    .sw-copy__body{max-width:none;font-size:clamp(.98rem,3.6vw,1.1rem);} .sw-scene__video,.sw-scene__still,.sw-scene__rest{object-position:center 46%;}
    .sw-hint{bottom:calc(20px + env(safe-area-inset-bottom));}
    .sw-route{gap:16px;inset-inline-end:6px;} .sw-route__label{display:none;}
  }
  /* Portrait phones crop a 16:9 clip hard; keep the framing centred so the focal
     subject (which the camera dives toward) stays in view. */
  @media (max-width:860px) and (orientation:portrait){
    .sw-scene__video,.sw-scene__still,.sw-scene__rest{object-position:center 44%;}
  }
  /* Touch: give the route dots a finger-sized hit area without growing the visible dot. */
  @media (hover:none) and (pointer:coarse){
    .sw-route{padding:14px 6px;}
    .sw-route__dot{width:28px;height:28px;}
    .sw-btn{padding:15px 26px;}
  }
  @media (prefers-reduced-motion:reduce){ .sw-hint i::after{animation:none;} .sw-pt{display:none;}
    .sw-topbar,.sw-scrollbar,.sw-hint,.sw-route,.sw-copylayer::before{animation:none;} }
  .sw-topbar,.sw-route,.sw-scrollbar,.sw-sky,.sw-copylayer{transition:opacity .4s;}
  .sw-root.sw-done .sw-topbar,.sw-root.sw-done .sw-route,.sw-root.sw-done .sw-scrollbar,.sw-root.sw-done .sw-sky,.sw-root.sw-done .sw-copylayer{opacity:0;pointer-events:none;}
  /* The bar is a transparent strip across the whole top edge, above the host's
     layers; only its controls take clicks, so a host's own mark under it (the
     flying logo) stays clickable. */
  .sw-topbar{pointer-events:none;} .sw-topbar>*{pointer-events:auto;}
  .sw-root.sw-done .sw-topbar>*{pointer-events:none;}
  .sw-root.sw-keep-topbar.sw-done .sw-topbar{opacity:1;}
  .sw-root.sw-keep-topbar.sw-done .sw-topbar>*{pointer-events:auto;}
  /* Stage gets its own, slightly longer hand-off: a forward zoom + dissolve
     instead of a plain fade — reads as "flying into" the page underneath,
     matching the flythrough itself rather than just cutting the video off.
     A host that parks the clip's own last frame underneath sets
     --sw-handoff-scale:1, so the dissolve lands on the same picture. */
  .sw-stage{transition:opacity .6s ease-in,transform .6s ease-in;transform-origin:center center;}
  .sw-root.sw-done .sw-stage{opacity:0;transform:scale(var(--sw-handoff-scale,1.4));pointer-events:none;}
  `;
  // Wrap in a cascade layer so the page's own theme tokens (unlayered
  // :root / .sw-root { --sw-bg / --sw-ink / --sw-accent … }) always win over
  // these defaults, regardless of injection order. Enables clean dark themes.
  const style = document.createElement('style'); style.id = 'sw-css';
  style.textContent = '@layer sw {\n' + css + '\n}';
  document.head.appendChild(style);
}

export { mountScrollWorld };
