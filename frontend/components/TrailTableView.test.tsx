// @vitest-environment jsdom
//
// #1938: the trail-name cell previously only navigated via the <TableRow>'s own onClick — no
// <a> anywhere in the row, so right-click "open in new tab" / middle-click had nothing to attach
// to, and the row's tabIndex={0}/role="link" duplicated the focus stop once a real link existed.
// Follows EventTableView.test.tsx's #1925/#1933 precedent exactly (same underlying bug, same fix
// shape — a RouterLink nested inside the name cell, row keeps its plain onClick for clicks
// elsewhere, and tabIndex/role="link"/onKeyDown are removed from the row).
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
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

import TrailTableView from './TrailTableView';

function makeTrail(overrides: Partial<Trail> = {}): Trail {
    return {
        id: overrides.slug ?? 'trail-1',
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

function renderTable(trails: Trail[]) {
    const theme = createAppTheme('light');
    return render(
        <HistoryRouter history={createMemoryHistory()}>
            <ThemeProvider theme={theme}>
                <TrailTableView
                    trails={trails}
                    favorites={[]}
                    onToggleFavorite={() => {}}
                    sortField="name"
                    sortDir="asc"
                    onSortChange={() => {}}
                />
            </ThemeProvider>
        </HistoryRouter>
    );
}

// Mirrors EventTableView.test.tsx's renderTableWithHistorySpy — spying on history.push directly
// sidesteps React 18's event-handler batching: two synchronous navigate() calls from the same
// click (row onClick + the link's own click-through, if stopPropagation were missing) would each
// still call history.push once, even though React only re-renders once with the final location.
function renderTableWithHistorySpy(trails: Trail[]) {
    const theme = createAppTheme('light');
    const history = createMemoryHistory();
    const pushSpy = vi.spyOn(history, 'push');
    const utils = render(
        <HistoryRouter history={history}>
            <ThemeProvider theme={theme}>
                <TrailTableView
                    trails={trails}
                    favorites={[]}
                    onToggleFavorite={() => {}}
                    sortField="name"
                    sortDir="asc"
                    onSortChange={() => {}}
                />
            </ThemeProvider>
        </HistoryRouter>
    );
    return { ...utils, pushSpy };
}

describe('TrailTableView trail-name cell renders as a real anchor, not click-only (#1938)', () => {
    it('renders the trail name as an <a href="/trails/<slug>">', () => {
        const { container } = renderTable([makeTrail({ slug: 'esjan', name: 'Esjan' })]);

        expect(screen.getByText('Esjan')).not.toBeNull();
        const link = container.querySelector('a[href="/trails/esjan"]');
        expect(link).not.toBeNull();
        expect(link!.tagName).toBe('A');
        expect(link!.textContent).toBe('Esjan');
    });

    it('calls history.push exactly once when clicking the name link, not twice via row onClick bubbling', () => {
        const { container, pushSpy } = renderTableWithHistorySpy([makeTrail({ slug: 'esjan', name: 'Esjan' })]);

        const link = container.querySelector('a[href="/trails/esjan"]') as HTMLAnchorElement;
        fireEvent.click(link);

        expect(pushSpy).toHaveBeenCalledTimes(1);
    });

    it('clicking elsewhere in the row still navigates via the row\'s own onClick', () => {
        const { container, pushSpy } = renderTableWithHistorySpy([makeTrail({ slug: 'esjan', name: 'Esjan' })]);

        const row = container.querySelectorAll('tbody tr')[0];
        fireEvent.click(row);

        expect(pushSpy).toHaveBeenCalledTimes(1);
    });
});

describe('TrailTableView table row is not a second keyboard tab stop (#1938)', () => {
    it('TableRow has no role="link" or tabIndex, while its name anchor still has an href', () => {
        const { container } = renderTable([makeTrail({ slug: 'esjan', name: 'Esjan' })]);

        const row = container.querySelectorAll('tbody tr')[0];
        expect(row.getAttribute('role')).not.toBe('link');
        expect(row.getAttribute('tabindex')).toBeNull();
        expect(container.querySelector('a[href="/trails/esjan"]')).not.toBeNull();
    });
});
