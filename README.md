# Wings Real Estate — Website

Next.js 14 (App Router) + TypeScript + Tailwind + next-intl (EN/HE, RTL) + Firebase.

## Status: M1 — project shell

Built so far: i18n/RTL routing, brand design tokens, fonts, Header/Footer,
Hero/About/Why-Us/Lead-form sections with real copy, Firebase client + admin
SDK wiring (no credentials yet).

Not yet wired: lead submission to Firestore/CRM (M3), admin dashboard (M4–M5),
marketing video / interactive map / featured projects sections (M2).

## Setup

```bash
npm install
cp .env.example .env.local   # fill in Firebase config once the project exists
npm run dev
```

Visit `http://localhost:3000` (English) or `http://localhost:3000/he` (Hebrew).

## Environment variables

See `.env.example`. The `NEXT_PUBLIC_FIREBASE_*` values come from Firebase
Console → Project settings → General → Your apps. The `FIREBASE_ADMIN_*`
values come from Project settings → Service accounts → Generate new private
key — keep these secret, never commit `.env.local`.

`SEHEL_CRM_PROJECT_ID` is the project key for the client's Sehel CRM
(https://crm.sehel.co.il). Every lead is saved to the Firestore `leads`
collection regardless; if this var is set, it's also forwarded to Sehel CRM.

Each lead carries its source: UTM tags, Google Ads click IDs (gclid / gbraid /
wbraid, or the `_gcl_aw` cookie), fbclid, Google campaign / ad group IDs and
ValueTrack values from the ad URL, the referrer, the landing page and the page
the form was sent from. They're captured on landing (`src/lib/tracking.ts`,
kept 90 days in localStorage and a first-party cookie; a new ad click replaces
them). Sehel's lead API has no UTM / click-ID fields, so `src/lib/leads.ts`
maps them onto what it has: `media_source` (גוגל / פייסבוק / אתר by channel,
then the referring site's domain, e.g. "גוגל / google.com"),
`lead_media_prefix` (the campaign), `ref_url` (the landing URL with its ad
parameters), `get_adv` (marketing consent), and the full set as a "Source"
block in `lead_comment`.
