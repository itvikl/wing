'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { submitLead } from '@/lib/leads';
import { composePhone, guessCountry } from '@/lib/dialCodes';
import { getAttribution, newEventId, reportStat, trackEvent } from '@/lib/tracking';
import { localePath } from '@/lib/contact';

const FIELD =
  'w-full rounded-none border-0 border-b border-neutral-100/45 bg-transparent px-0 py-3 text-lg text-neutral-100 focus:border-accent-light focus:outline-none';
const LABEL = 'grid gap-1.5 font-display text-base text-neutral-100/85';

/**
 * Name, phone, email and an arrow, on the edge of a project's opening photo:
 * for whoever is convinced by the first screen. A local phone number gets the
 * dial code of the visitor's country (from their time zone), or they type it
 * with +. Sends the same lead as the full form, marked with the project.
 */
export function QuickLeadForm({ title, text, sentText, project }: { title: string; text: string; sentText: string; project: string }) {
  const t = useTranslations('leadForm');
  const locale = useLocale();
  const [country, setCountry] = useState(locale === 'he' ? 'IL' : 'US');
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');

  useEffect(() => setCountry(guessCountry(locale)), [locale]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (key: string) => String(data.get(key) ?? '').trim();
    const phoneInput = form.elements.namedItem('phone') as HTMLInputElement;
    const phone = composePhone(country, text('phone'));
    if (!/^\+?\d{7,15}$/.test(phone)) {
      phoneInput.setCustomValidity(locale === 'he' ? 'נא להזין מספר טלפון תקין' : 'Please enter a valid phone number');
      phoneInput.reportValidity();
      return;
    }
    setStatus('sending');
    const eventId = newEventId();
    try {
      await submitLead({
        name: text('name'),
        phone,
        country,
        email: text('email'),
        locale,
        refUrl: window.location.href,
        project,
        eventId,
        attribution: getAttribution(),
      });
      trackEvent('Lead', { content_name: `Project: ${project}` }, eventId);
      reportStat('lead_other');
      setStatus('sent');
    } catch (error) {
      console.error('Quick lead failed', error);
      setStatus('error');
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="grid items-end gap-x-8 gap-y-5 rounded-3xl border border-white/15 bg-primary/90 px-8 py-8 shadow-[0_28px_70px_-14px_rgba(0,0,0,0.5)] backdrop-blur-xl md:px-10 lg:grid-cols-[auto_repeat(3,minmax(0,1fr))_auto]"
    >
      <div className="pb-2">
        <p className="font-display text-[28px] font-semibold leading-tight text-neutral-100 lg:whitespace-nowrap xl:text-[32px]">{title}</p>
        {text && <p className="mt-2 text-base font-light text-neutral-200/85">{text}</p>}
      </div>

      {status === 'sent' ? (
        <p role="status" className="pb-3 font-display text-xl text-accent-light lg:col-span-4">
          {sentText}
        </p>
      ) : (
        <>
          <label className={LABEL}>
            {t('name')}
            <input name="name" required maxLength={200} autoComplete="name" className={FIELD} />
          </label>
          <label className={LABEL}>
            {t('phone')}
            <input
              name="phone"
              type="tel"
              inputMode="tel"
              required
              maxLength={30}
              autoComplete="tel"
              dir="ltr"
              onInput={(e) => e.currentTarget.setCustomValidity('')}
              className={`${FIELD} rtl:text-right`}
            />
          </label>
          <label className={LABEL}>
            {t('email')}
            <input name="email" type="email" maxLength={200} autoComplete="email" dir="ltr" className={`${FIELD} rtl:text-right`} />
          </label>
          <button
            type="submit"
            disabled={status === 'sending'}
            aria-label={t('submit')}
            className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-primary-dark transition-[background-color,transform] hover:bg-accent-light hover:-translate-x-0.5 disabled:opacity-60 ltr:hover:translate-x-0.5"
          >
            <svg viewBox="0 0 24 24" className="h-7 w-7 ltr:rotate-180" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M19 12H5M11 6l-6 6 6 6" />
            </svg>
          </button>
        </>
      )}

      {status !== 'sent' && (
        <p className="text-sm text-neutral-200/65 lg:col-span-5">
          {t('privacyNote')}{' '}
          <a href={localePath(locale, '/privacy')} target="_blank" className="underline underline-offset-2 hover:text-accent-light">
            {t('privacyLink')}
          </a>
          {status === 'error' && <span role="alert" className="ms-3 text-red-300">{t('error')}</span>}
        </p>
      )}
    </form>
  );
}
