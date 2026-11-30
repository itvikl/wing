'use client';

import Script from 'next/script';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { captureAttribution, trackEvent } from '@/lib/tracking';

/**
 * Meta Pixel (when `pixelId` is set), Google Tag Manager (when `gtmId` is set),
 * first-touch campaign attribution, and a Contact event for every phone,
 * WhatsApp or email link clicked anywhere on the site — the floating button,
 * the footer, the header and the flight's topbar alike, without each having to
 * report itself — and a project_click for every link to a project's page.
 */
export function Tracking({ pixelId, gtmId }: { pixelId?: string; gtmId?: string }) {
  const pathname = usePathname();
  const countedPath = useRef(pathname);

  useEffect(() => {
    captureAttribution();
  }, []);

  // The snippet below counts the first page view; client-side navigations
  // between pages count their own. Keyed on the path itself, so an effect
  // that runs twice (React's dev Strict Mode) still counts a page once.
  useEffect(() => {
    if (countedPath.current === pathname) return;
    countedPath.current = pathname;
    window.fbq?.('track', 'PageView');
    // Tag Manager only sees the first page load by itself (its gtm.js event);
    // a move between pages here doesn't reload the page, so say so.
    window.dataLayer?.push({ event: 'page_view', page_path: pathname, page_location: window.location.href });
  }, [pathname]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a');
      const href = link?.getAttribute('href') ?? '';
      const method = href.startsWith('tel:')
        ? 'phone'
        : /(^https?:\/\/)?(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)/.test(href)
          ? 'whatsapp'
          : href.startsWith('mailto:')
            ? 'email'
            : null;
      if (method) trackEvent('Contact', { method });
      // A click through to a project's page, from the gallery or anywhere
      // else. Tag Manager only (an engagement signal, not one of Meta's
      // standard events).
      const project = href.match(/^\/(?:he\/)?projects\/([^/?#]+)/)?.[1];
      if (project) window.dataLayer?.push({ event: 'project_click', project });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  const pixel = !!pixelId && /^\d+$/.test(pixelId);
  const gtm = !!gtmId && /^GTM-[A-Z0-9]+$/.test(gtmId);
  if (!pixel && !gtm) return null;

  return (
    <>
      {pixel && (
        <>
          <Script id="meta-pixel" strategy="afterInteractive">
            {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixelId}');fbq('track','PageView');`}
          </Script>
          <noscript>
            {/* eslint-disable-next-line @next/next/no-img-element -- Meta's no-JS beacon, not content */}
            <img height="1" width="1" style={{ display: 'none' }} alt="" src={`https://www.facebook.com/tr?id=${pixelId}&ev=PageView&noscript=1`} />
          </noscript>
        </>
      )}
      {gtm && (
        <>
          {/* Google's own container snippet. Automated browsers (our test runs,
              crawlers that run scripts) are left out so they don't land in the
              agency's reports — the same rule as the site's own Reports screen. */}
          <Script id="gtm" strategy="afterInteractive">
            {`if(!navigator.webdriver){(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${gtmId}');}`}
          </Script>
          <noscript>
            <iframe
              src={`https://www.googletagmanager.com/ns.html?id=${gtmId}`}
              height="0"
              width="0"
              style={{ display: 'none', visibility: 'hidden' }}
              title="Google Tag Manager"
            />
          </noscript>
        </>
      )}
    </>
  );
}
