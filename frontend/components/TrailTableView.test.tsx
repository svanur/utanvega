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

// #1954: difficulty/activityType were listed in the SortField union and had live comparator
// cases in sortedTrails, but no header ever called handleSort('difficulty')/('activityType') —
// the columns array that drives the clickable headers only listed name/length/elevationGain/
// elevationLoss, so both comparators were dead code. These tests cover the new headers, their
// matching body cells, and that clicking them reaches onSortChange with the right field.
describe('TrailTableView difficulty/activityType columns (#1954)', () => {
    it('renders clickable headers for difficulty and activity type', () => {
        const onSortChange = vi.fn();
        const theme = createAppTheme('light');
        render(
            <HistoryRouter history={createMemoryHistory()}>
                <ThemeProvider theme={theme}>
                    <TrailTableView
                        trails={[makeTrail()]}
                        favorites={[]}
                        onToggleFavorite={() => {}}
                        sortField="name"
                        sortDir="asc"
                        onSortChange={onSortChange}
                    />
                </ThemeProvider>
            </HistoryRouter>
        );

        fireEvent.click(screen.getByText('Difficulty'));
        expect(onSortChange).toHaveBeenCalledWith('difficulty');

        fireEvent.click(screen.getByText('Activity'));
        expect(onSortChange).toHaveBeenCalledWith('activityType');
    });

    it('renders a difficulty chip and an activity type chip in the body row', () => {
        renderTable([makeTrail({ difficulty: 'Hard', activityType: 'Hiking' })]);

        // The name cell already renders a difficulty/activityType chip (#1954 leaves that as-is),
        // so assert on getAllByText rather than getByText — the new column duplicates the label.
        expect(screen.getAllByText('Hard').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Hiking').length).toBeGreaterThan(0);
    });

    it('sorts rows by DIFFICULTY_ORDER when sortField is difficulty', () => {
        const trails = [
            makeTrail({ slug: 'a', name: 'A', difficulty: 'Expert' }),
            makeTrail({ slug: 'b', name: 'B', difficulty: 'Easy' }),
            makeTrail({ slug: 'c', name: 'C', difficulty: 'Moderate' }),
        ];
        const theme = createAppTheme('light');
        const { container } = render(
            <HistoryRouter history={createMemoryHistory()}>
                <ThemeProvider theme={theme}>
                    <TrailTableView
                        trails={trails}
                        favorites={[]}
                        onToggleFavorite={() => {}}
                        sortField="difficulty"
                        sortDir="asc"
                        onSortChange={() => {}}
                    />
                </ThemeProvider>
            </HistoryRouter>
        );

        const names = Array.from(container.querySelectorAll('tbody tr')).map(row => row.querySelector('a')?.textContent);
        expect(names).toEqual(['B', 'C', 'A']);
    });

    it('sorts rows by locale-compared activityType when sortField is activityType', () => {
        const trails = [
            makeTrail({ slug: 'a', name: 'A', activityType: 'TrailRunning' }),
            makeTrail({ slug: 'b', name: 'B', activityType: 'Cycling' }),
            makeTrail({ slug: 'c', name: 'C', activityType: 'Hiking' }),
        ];
        const theme = createAppTheme('light');
        const { container } = render(
            <HistoryRouter history={createMemoryHistory()}>
                <ThemeProvider theme={theme}>
                    <TrailTableView
                        trails={trails}
                        favorites={[]}
                        onToggleFavorite={() => {}}
                        sortField="activityType"
                        sortDir="asc"
                        onSortChange={() => {}}
                    />
                </ThemeProvider>
            </HistoryRouter>
        );

        const names = Array.from(container.querySelectorAll('tbody tr')).map(row => row.querySelector('a')?.textContent);
        expect(names).toEqual(['B', 'C', 'A']);
    });

    it('empty-state row colSpan matches the new 11-column total', () => {
        const { container } = renderTable([]);

        const emptyCell = container.querySelector('tbody tr td[colspan]');
        expect(emptyCell?.getAttribute('colspan')).toBe('11');
    });
});

// #1955: list view's 'popular' sort option (TrailList.tsx) had no table-view equivalent — the
// SortField union and columns array had no view-count column, so switching from list view while
// sorted by 'popular' silently fell back to a default table sort. These tests cover the new
// popularity column header, its body cell, and the comparator (missing viewCount treated as 0,
// matching useTrails.ts's `|| 0`).
describe('TrailTableView popularity column (#1955)', () => {
    it('renders a clickable popularity header that reaches onSortChange', () => {
        const onSortChange = vi.fn();
        const theme = createAppTheme('light');
        render(
            <HistoryRouter history={createMemoryHistory()}>
                <ThemeProvider theme={theme}>
                    <TrailTableView
                        trails={[makeTrail()]}
                        favorites={[]}
                        onToggleFavorite={() => {}}
                        sortField="name"
                        sortDir="asc"
                        onSortChange={onSortChange}
                    />
                </ThemeProvider>
            </HistoryRouter>
        );

        fireEvent.click(screen.getByText('Popularity'));
        expect(onSortChange).toHaveBeenCalledWith('popularity');
    });

    it('renders the viewCount in the body row, treating a missing viewCount as 0', () => {
        renderTable([
            makeTrail({ slug: 'with-views', name: 'With Views', viewCount: 42 }),
            makeTrail({ slug: 'no-views', name: 'No Views', viewCount: undefined }),
        ]);

        expect(screen.getByText('42')).not.toBeNull();
        expect(screen.getByText('0')).not.toBeNull();
    });

    it('sorts rows descending by viewCount when sortField is popularity and sortDir is desc', () => {
        const trails = [
            makeTrail({ slug: 'a', name: 'A', viewCount: 5 }),
            makeTrail({ slug: 'b', name: 'B', viewCount: 50 }),
            makeTrail({ slug: 'c', name: 'C', viewCount: undefined }),
        ];
        const theme = createAppTheme('light');
        const { container } = render(
            <HistoryRouter history={createMemoryHistory()}>
                <ThemeProvider theme={theme}>
                    <TrailTableView
                        trails={trails}
                        favorites={[]}
                        onToggleFavorite={() => {}}
                        sortField="popularity"
                        sortDir="desc"
                        onSortChange={() => {}}
                    />
                </ThemeProvider>
            </HistoryRouter>
        );

        const names = Array.from(container.querySelectorAll('tbody tr')).map(row => row.querySelector('a')?.textContent);
        expect(names).toEqual(['B', 'A', 'C']);
    });
});
