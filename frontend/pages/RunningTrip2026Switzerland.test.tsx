// @vitest-environment jsdom
//
// #1983: PR #1982 added excludePromoFlags={['ad_top_promo_2']} to RunningTrip2026Switzerland's
// <Layout> call with no test covering it. This mirrors AdventCalendarPage.test.tsx's
// layoutPropsSpy pattern (its #1979 excludePromoFlags assertion) to close that gap.
import type { ReactNode } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';

afterEach(cleanup);

// RunningTrip2026Switzerland's t() calls need a real, initialized i18next instance (react-i18next's
// useTranslation() otherwise falls back to raw keys) — same setup as AdventCalendarPage.test.tsx.
void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// Mocked the same way AdventCalendarPage.test.tsx does: a bare passthrough that also records
// every prop Layout is called with (via layoutPropsSpy), so excludePromoFlags can be asserted
// without needing a real PromoStrip render (jsdom has no window.matchMedia, which a real Layout
// render depends on via useMediaQuery).
const { layoutPropsSpy } = vi.hoisted(() => ({ layoutPropsSpy: vi.fn() }));
vi.mock('../components/Layout', () => ({
    default: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) => {
        layoutPropsSpy(props);
        return <div>{children}</div>;
    },
}));

import RunningTrip2026Switzerland from './RunningTrip2026Switzerland';

function renderPage() {
    return render(
        <MemoryRouter>
            <RunningTrip2026Switzerland mode="light" onToggleMode={() => {}} />
        </MemoryRouter>,
    );
}

describe('RunningTrip2026Switzerland (#1983)', () => {
    it('renders its title', () => {
        renderPage();
        expect(screen.getByText(en.runningTrip.title)).not.toBeNull();
    });

    it('passes excludePromoFlags={["ad_top_promo_2"]} to Layout', () => {
        renderPage();

        expect(layoutPropsSpy).toHaveBeenCalledWith(
            expect.objectContaining({ excludePromoFlags: ['ad_top_promo_2'] }),
        );
    });
});
