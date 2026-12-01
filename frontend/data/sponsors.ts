// ─────────────────────────────────────────────────────────────────────────────
// Single source of truth for all sponsor logos and promo slot content.
//
// SponsorStrip  → imports SPONSORS
// PromoStrip    → imports PROMO_SLOTS
// admin/src/data/sponsors.ts → synced copy for SponsorsPage (read-only)
//
// After editing this file, run:
//   .\scripts\sync-sponsors.ps1
// ─────────────────────────────────────────────────────────────────────────────

export interface Sponsor {
    flag: string;
    name: string;
    href: string;
    img: string;
    position: 'top' | 'bottom';
}

export interface PromoSlot {
    flag: string;
    name: string;
    img: string;
    href: string;
    alt: string;
    position: 'top' | 'bottom';
    /** If set, renders a text + CTA button overlay from these i18n keys: .title / .dates / .cta */
    textOverlay?: { i18nPrefix: string };
    /** 'wide' renders full-width at natural aspect ratio, no crop — for non-square banners. Defaults to 'card'. */
    shape?: 'card' | 'wide';
    /**
     * Slots sharing the same rotationGroup occupy one physical slot: PromoStrip picks exactly one
     * enabled member at random per render (not persisted across loads). Omit for standalone slots.
     */
    rotationGroup?: string;
    /**
     * Fallback passed to useFeatureFlags().isEnabled() when the flag hasn't been created in
     * admin yet (unknown flags default to true there). Set to false for a slot that must stay
     * hidden until the owner creates+toggles its flag — e.g. a brand-new campaign slot. Omit for
     * existing slots to keep the standard unknown-flag-defaults-true behavior.
     */
    defaultEnabled?: boolean;
    notes: string;
}

/** True for hrefs that leave the site — these open in a new tab. */
export const isExternalHref = (href: string) => /^https?:\/\//i.test(href);

export const SPONSORS: Sponsor[] = [
    { flag: 'ad_top_sponsor_garmin',    name: 'Garmin', href: 'https://garminbudin.is/', img: '/sponsors/garmin.avif', position: 'top' },
    { flag: 'ad_top_sponsor_craft',     name: 'Craft',  href: 'https://craftverslun.is/', img: '/sponsors/craft.avif', position: 'top' },
    { flag: 'ad_bottom_sponsor_garmin', name: 'Garmin', href: 'https://garminbudin.is/', img: '/sponsors/garmin.avif', position: 'bottom' },
    { flag: 'ad_bottom_sponsor_craft',  name: 'Craft',  href: 'https://craftverslun.is/', img: '/sponsors/craft.avif', position: 'bottom' },
];

export const PROMO_SLOTS: PromoSlot[] = [
    {
        flag: 'ad_top_promo_1',
        name: 'Útivistaáskorun 2026',
        img: '/sponsors/challenge-2026.avif',
        href: 'https://passportage.com/p/utivistaaskorun',
        alt: 'Útivistaáskorun 2026',
        position: 'top',
        notes: 'Text baked into image — update image file to change copy. Links out to Passportage.',
    },
    {
        flag: 'ad_top_promo_2',
        name: 'Hlaupaferð í Svissnesku Alpana',
        img: '/sponsors/running-trip-2026.avif',
        href: '/shop/running-trip',
        alt: 'Hlaupaferð í Svissnesku Alpana',
        position: 'top',
        textOverlay: { i18nPrefix: 'promos.runningTrip' },
        notes: 'Text overlay rendered from i18n — update promos.runningTrip.* keys',
    },
    {
        flag: 'ad_top_promo_3',
        name: 'Hlaupaferð til Sviss - júní 2027',
        img: '/sponsors/hlaupaferd-til-sviss.png',
        href: 'https://verslun.hlaupadagskra.is/',
        alt: 'Hlaupaferð til Sviss, júní 2027 - Skráning hafin',
        position: 'top',
        shape: 'wide',
        rotationGroup: 'top_promo_3',
        notes: 'Text baked into image, 900x120. Toggle ad_top_promo_3 off in admin when the campaign ends. Rotates with ad_top_promo_4 — shares slot via rotationGroup top_promo_3.',
    },
    {
        flag: 'ad_top_promo_4',
        name: 'Jólaleikur 2026',
        img: '/sponsors/joladagatal-2026-banner.png',
        href: '/jolaleikur/2026',
        alt: 'Jólaleikur 2026',
        position: 'top',
        shape: 'wide',
        rotationGroup: 'top_promo_3',
        notes: 'Internal link to the advent calendar game at /jolaleikur/2026. Rotates with ad_top_promo_3 — shares slot via rotationGroup top_promo_3. Excluded via excludePromoFlags on /jolaleikur/2026 itself (#1979), where the big banner variant renders directly in page content instead.',
    },
    {
        flag: 'ad_bottom_promo_1',
        name: 'Útivistaáskorun 2026',
        img: '/sponsors/challenge-2026.avif',
        href: 'https://passportage.com/p/utivistaaskorun',
        alt: 'Útivistaáskorun 2026',
        position: 'bottom',
        notes: 'Text baked into image — update image file to change copy. Links out to Passportage.',
    },
    {
        flag: 'ad_bottom_promo_2',
        name: 'Promo slot (bottom right)',
        img: '/sponsors/running-trip-2026.avif',
        href: '/',
        alt: 'Promo slot bottom 2',
        position: 'bottom',
        notes: 'Bottom slot — replace img and href when in use',
    },
];

/** Combined metadata for the admin Sponsors page. */
export const SPONSOR_ADS = [
    ...SPONSORS.map(s => ({
        name: s.name,
        flag: s.flag,
        image: s.img,
        href: s.href,
        type: 'External' as const,
        placement: s.position === 'top' ? 'SponsorStrip (top)' : 'SponsorStrip (bottom)',
        notes: s.position === 'top' ? 'Small logo bar above content' : 'Small logo bar below content',
    })),
    ...PROMO_SLOTS.map(p => ({
        name: p.name,
        flag: p.flag,
        image: p.img,
        href: p.href,
        type: isExternalHref(p.href) ? ('External' as const) : ('Internal' as const),
        placement: p.position === 'top' ? 'PromoStrip (top)' : 'PromoStrip (bottom)',
        notes: p.notes,
    })),
];
