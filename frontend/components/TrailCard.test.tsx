// @vitest-environment jsdom
//
// #1938: the trail name previously navigated only via CardActionArea's own onClick (handleClick)
// — no <a> anywhere on the card except the unrelated YouTube "360°" link — so right-click "open in
// new tab" / middle-click on the card had nothing to attach to. The name now wraps in a RouterLink
// with its own stopPropagation, same pattern as EventTableView.test.tsx's #1925/#1933 precedent.
// These tests also pin down that handleClick's pre-existing swipe/quick-view suppression (the
// actual regression risk of wrapping part of the CardActionArea in a nested link) still works.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter, UNSAFE_createMemoryHistory as createMemoryHistory } from 'react-router-dom';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import { createAppTheme } from '../theme';
import type { Trail } from '../hooks/useTrails';

afterEach(cleanup);

void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// TrailCard pulls useTickedTrails -> useAuthContext -> supabase, and useLoginEnabled ->
// isSupabaseConfigured — both orthogonal to the name-link under test here and would otherwise
// need their own Supabase client setup just to mount. Stubbed to bare passthroughs, same
// "heavy but orthogonal" precedent TrailList.test.tsx uses for TrailCard itself.
vi.mock('../hooks/useTickedTrails', () => ({
    useTickedTrails: () => ({ tickedSlugs: new Set<string>() }),
}));
vi.mock('../hooks/useLoginEnabled', () => ({
    useLoginEnabled: () => false,
}));
vi.mock('../hooks/useFavorites', () => ({
    useFavorites: () => ({ isFavorite: () => false, toggleFavorite: vi.fn() }),
}));
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({ flags: {}, loaded: true, isEnabled: () => false }),
}));

import { TrailCard } from './TrailCard';

function makeTrail(overrides: Partial<Trail> = {}): Trail {
    return {
        id: 'trail-1',
        name: 'Esjan',
        slug: 'esjan',
        length: 8000,
        elevationGain: 780,
        elevationLoss: 780,
        status: 'Published',
        activityType: 'TrailRunning',
        trailType: 'OutAndBack',
        difficulty: 'Moderate',
        startLatitude: 64.2,
        startLongitude: -21.7,
        locations: [],
        ...overrides,
    };
}

function renderCard(trail: Trail, props: Partial<React.ComponentProps<typeof TrailCard>> = {}) {
    const theme = createAppTheme('light');
    return render(
        <HistoryRouter history={createMemoryHistory()}>
            <ThemeProvider theme={theme}>
                <TrailCard trail={trail} {...props} />
            </ThemeProvider>
        </HistoryRouter>
    );
}

// Mirrors EventTableView.test.tsx's renderTableWithHistorySpy — spying on history.push directly
// sidesteps React 18's event-handler batching, catching a duplicate navigate() even though React
// would only re-render once with the final location either way.
function renderCardWithHistorySpy(trail: Trail, props: Partial<React.ComponentProps<typeof TrailCard>> = {}) {
    const theme = createAppTheme('light');
    const history = createMemoryHistory();
    const pushSpy = vi.spyOn(history, 'push');
    const utils = render(
        <HistoryRouter history={history}>
            <ThemeProvider theme={theme}>
                <TrailCard trail={trail} {...props} />
            </ThemeProvider>
        </HistoryRouter>
    );
    return { ...utils, pushSpy };
}

describe('TrailCard trail name renders as a real anchor, not click-only (#1938)', () => {
    it('non-compact: renders the trail name as an <a href="/trails/<slug>">', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const link = container.querySelector('a[href="/trails/esjan"]');
        expect(link).not.toBeNull();
        expect(link!.tagName).toBe('A');
        expect(link!.textContent).toBe('Esjan');
    });

    it('compact: renders the trail name as an <a href="/trails/<slug>">', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan' }), { compact: true });

        const link = container.querySelector('a[href="/trails/esjan"]');
        expect(link).not.toBeNull();
        expect(link!.textContent).toBe('Esjan');
    });

    it('calls history.push exactly once when clicking the name link, not twice via CardActionArea bubbling', () => {
        const { container, pushSpy } = renderCardWithHistorySpy(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const link = container.querySelector('a[href="/trails/esjan"]') as HTMLAnchorElement;
        fireEvent.click(link);

        expect(pushSpy).toHaveBeenCalledTimes(1);
    });

    it('the YouTube "360°" link is unchanged — still its own anchor, not nested inside the new name link', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan', youtubeUrl: 'https://youtube.com/watch?v=abc' }));

        const youtubeLink = container.querySelector('a[href="https://youtube.com/watch?v=abc"]');
        expect(youtubeLink).not.toBeNull();
        expect(youtubeLink!.getAttribute('target')).toBe('_blank');
        // Not nested inside the name link, nor vice versa.
        const nameLink = container.querySelector('a[href="/trails/esjan"]');
        expect(nameLink!.contains(youtubeLink)).toBe(false);
        expect(youtubeLink!.contains(nameLink)).toBe(false);
    });
});

describe('TrailCard CardActionArea does not nest <a> inside a <button> (#1942)', () => {
    it('non-compact: no <a> is a descendant of a <button> anywhere in the card', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan', youtubeUrl: 'https://youtube.com/watch?v=abc' }));

        const anchors = container.querySelectorAll('a');
        expect(anchors.length).toBeGreaterThan(0);
        anchors.forEach(anchor => {
            expect(anchor.closest('button')).toBeNull();
        });
    });

    it('compact: no <a> is a descendant of a <button> anywhere in the card', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan', youtubeUrl: 'https://youtube.com/watch?v=abc' }), { compact: true });

        const anchors = container.querySelectorAll('a');
        expect(anchors.length).toBeGreaterThan(0);
        anchors.forEach(anchor => {
            expect(anchor.closest('button')).toBeNull();
        });
    });

    it('CardActionArea itself renders as a <div>, not a native <button>', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        expect(actionArea.tagName).toBe('DIV');
    });

    it('CardActionArea keeps role="button" and tabIndex=0 so keyboard focus/activation is not worse than the native button it replaced', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        expect(actionArea.getAttribute('role')).toBe('button');
        expect(actionArea.getAttribute('tabindex')).toBe('0');
    });

    it('pressing Enter on the focused CardActionArea navigates (MUI ButtonBase keyboard activation)', () => {
        const { container, pushSpy } = renderCardWithHistorySpy(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        actionArea.focus();
        fireEvent.keyDown(actionArea, { key: 'Enter' });

        expect(pushSpy).toHaveBeenCalledTimes(1);
    });

    it('the favorite-star IconButton stays a sibling of CardActionArea, not nested inside it', () => {
        const { container } = renderCard(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        const favoriteButtons = container.querySelectorAll('button');
        // The favorite star is the only remaining native <button> on the card now that
        // CardActionArea itself is a <div> — confirm it sits outside, not inside, actionArea.
        expect(favoriteButtons.length).toBeGreaterThan(0);
        favoriteButtons.forEach(button => {
            expect(actionArea.contains(button)).toBe(false);
        });
    });
});

describe('TrailCard swipe/quick-view click suppression is unaffected by the name link (#1938)', () => {
    it('clicking the card body (not the name link) while mid-swipe does not navigate (handleClick\'s pre-existing guard)', () => {
        const { container, pushSpy } = renderCardWithHistorySpy(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        fireEvent.touchStart(actionArea, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchMove(actionArea, { touches: [{ clientX: 150, clientY: 100 }] });
        // swipeOffset is now 50 (> 10), so handleClick's `Math.abs(swipeOffset) < 10` guard
        // must suppress the click — same behavior as before the name link existed.
        fireEvent.click(actionArea);

        expect(pushSpy).not.toHaveBeenCalled();

        fireEvent.touchEnd(actionArea);
    });

    it('clicking the name link itself still navigates even with a tiny (<10px) touch move beforehand', () => {
        const { container, pushSpy } = renderCardWithHistorySpy(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        fireEvent.touchStart(actionArea, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchEnd(actionArea);

        const link = container.querySelector('a[href="/trails/esjan"]') as HTMLAnchorElement;
        fireEvent.click(link);

        expect(pushSpy).toHaveBeenCalledTimes(1);
    });

    // vercel[bot] review on PR #1940: the name link's own onClick only called
    // e.stopPropagation(), not e.preventDefault() — so a click landing on the name link while
    // mid-swipe or with quick-view already open still navigated via RouterLink's own default
    // behavior, bypassing the exact suppression handleClick enforces for the rest of the card.
    it('clicking the name link while mid-swipe (offset >= 10) does not navigate', () => {
        const { container, pushSpy } = renderCardWithHistorySpy(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        fireEvent.touchStart(actionArea, { touches: [{ clientX: 100, clientY: 100 }] });
        fireEvent.touchMove(actionArea, { touches: [{ clientX: 150, clientY: 100 }] });

        const link = container.querySelector('a[href="/trails/esjan"]') as HTMLAnchorElement;
        fireEvent.click(link);

        expect(pushSpy).not.toHaveBeenCalled();

        fireEvent.touchEnd(actionArea);
    });

    it('clicking the name link while quick-view is open (long-press triggered) does not navigate', () => {
        vi.useFakeTimers();
        const { container, pushSpy } = renderCardWithHistorySpy(makeTrail({ slug: 'esjan', name: 'Esjan' }));

        const actionArea = container.querySelector('.MuiCardActionArea-root') as HTMLElement;
        fireEvent.touchStart(actionArea, { touches: [{ clientX: 100, clientY: 100 }] });
        act(() => {
            vi.advanceTimersByTime(600); // triggers handleLongPress -> setQuickViewOpen(true)
        });
        vi.useRealTimers();

        const link = container.querySelector('a[href="/trails/esjan"]') as HTMLAnchorElement;
        fireEvent.click(link);

        expect(pushSpy).not.toHaveBeenCalled();

        fireEvent.touchEnd(actionArea);
    });
});
