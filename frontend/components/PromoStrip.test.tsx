// @vitest-environment jsdom
//
// #1979: covers the excludeFlags prop — the mechanism Layout uses on /jolaleikur/2026 to keep
// ad_top_promo_4 (which links back to that very page) out of its own rotation pool, while
// leaving its rotationGroup partner ad_top_promo_3 as the pool's sole member there.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import PromoStrip from './PromoStrip';

afterEach(cleanup);
void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// All top PromoSlots default-enabled (ad_top_promo_1/2/3/4 all defaultEnabled: true per
// sponsors.ts) — a flat `() => true` is enough; no per-flag toggling needed for this suite.
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({ flags: {}, loaded: true, isEnabled: () => true }),
}));

function renderStrip(excludeFlags?: string[]) {
    return render(
        <MemoryRouter>
            <PromoStrip position="top" excludeFlags={excludeFlags} />
        </MemoryRouter>,
    );
}

describe('PromoStrip excludeFlags (#1979)', () => {
    it('never renders an excluded flag, across repeated rotation draws', () => {
        for (let i = 0; i < 20; i++) {
            const { unmount } = renderStrip(['ad_top_promo_4']);
            expect(screen.queryByAltText('Jólaleikur 2026')).toBeNull();
            unmount();
        }
    });

    it('with no excludeFlags, the excluded slot remains a possible rotation pick', () => {
        // Rotation is random (Math.random) — rendering enough times makes a false "it's excluded"
        // pass vanishingly unlikely (odds of 0/40 picks out of a 2-way group ~= 2^-40) without
        // needing to stub Math.random.
        let sawIt = false;
        for (let i = 0; i < 40; i++) {
            const { unmount } = renderStrip();
            if (screen.queryByAltText('Jólaleikur 2026')) sawIt = true;
            unmount();
        }
        expect(sawIt).toBe(true);
    });
});
