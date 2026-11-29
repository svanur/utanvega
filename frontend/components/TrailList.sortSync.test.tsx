// @vitest-environment jsdom
//
// #1948: TrailTableView's sort lived entirely in its own internal state, so column clicks never
// reached the URL and `?sort=`/`view=table` bookmarks were ignored by the table. This file covers
// the fix's URL wiring end-to-end: TrailList now owns the table's sortField/sortDir, maps it
// to/from the list dropdown's SortOption via trailSort.ts, and reads/writes both through the same
// `sort`/`dir` URL params. A separate, lighter mock of useTrails than TrailList.test.tsx's is used
// here because these tests need setFilters to actually trigger a re-render (TrailList.test.tsx's
// mock leaves it a no-op vi.fn(), which is fine for that file's static-props assertions but can't
// exercise the viewMode<->sort round trip under test here).
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter, UNSAFE_createMemoryHistory as createMemoryHistory } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import { createAppTheme } from '../theme';
import type { Trail } from '../hooks/useTrails';

afterEach(cleanup);

// TrailList's viewMode useState initializer reads localStorage('utanvega-view-mode')
// (TrailList.tsx:183-189), and the ToggleButtonGroup's onChange writes it on every click
// (TrailList.tsx:1522) — real jsdom localStorage persists across tests in this file, so without
// clearing it, whichever viewMode a previous test last toggled to leaks into every test that
// follows, silently starting them in the wrong view.
beforeEach(() => {
    localStorage.clear();
});

void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

vi.mock('./TrailCard', () => ({
    TrailCard: ({ trail }: { trail: Trail }) => <div>{trail.name}</div>,
}));

// A minimal stand-in for the real TrailTableView — exposes the controlled sortField/sortDir props
// it receives as text, and two buttons that call onSortChange the same way the real column
// TableSortLabels do, so tests can drive the lifted sort state without mounting the real table.
vi.mock('./TrailTableView', () => ({
    default: ({ sortField, sortDir, onSortChange }: { sortField: string; sortDir: string; onSortChange: (field: string) => void }) => (
        <div data-testid="trail-table-view">
            <span data-testid="table-sort-field">{sortField}</span>
            <span data-testid="table-sort-dir">{sortDir}</span>
            <button onClick={() => onSortChange('length')}>sort-by-length</button>
            <button onClick={() => onSortChange('elevationLoss')}>sort-by-elevationLoss</button>
        </div>
    ),
}));

const { DEFAULT_FILTERS, mockTrailsState } = vi.hoisted(() => {
    const defaultFilters = {
        lengthBuckets: [],
        elevationGainBuckets: [],
        climbRatioBuckets: [],
        distanceBuckets: [],
        difficulties: [],
        locationSlugs: [],
        favoritesOnly: false,
        offlineOnly: false,
        selectedTags: [],
        selectedActivityTypes: [],
        sortBy: 'distance',
    };
    return {
        DEFAULT_FILTERS: defaultFilters,
        mockTrailsState: {
            trails: [] as unknown[],
            // Both reassigned on every render by the mocked useTrails below, to the live setState
            // functions of *this* mount — lets a test drive "geolocation resolves" or "the user
            // picked a different sort in list view" without needing real UI interactions for either.
            setUserLocation: null as ((loc: { lat: number; lng: number } | null) => void) | null,
            setFilters: null as ((updater: (f: typeof defaultFilters) => typeof defaultFilters) => void) | null,
        },
    };
});

// Unlike TrailList.test.tsx's static mock, filters/setFilters (and, for the #1952 review fixes,
// userLocation/setUserLocation) here are real React state local to each useTrails() call — the
// component under test drives it exactly like the real hook would, so the viewMode<->sort
// derivation effects in TrailList.tsx, and the geolocation-resolve effect, actually run and settle.
vi.mock('../hooks/useTrails', () => ({
    ALL_ACTIVITY_TYPES: ['TrailRunning', 'Running', 'Hiking', 'Cycling', 'FunRun', 'ObstacleCourse', 'CrossCountryRun'],
    DEFAULT_FILTERS,
    useTrendingTrails: () => ({ trending: [] }),
    useTrails: () => {
        const [filters, setFilters] = React.useState({ ...DEFAULT_FILTERS });
        const [userLocation, setUserLocation] = React.useState<{ lat: number; lng: number } | null>(null);
        mockTrailsState.setFilters = setFilters;
        mockTrailsState.setUserLocation = setUserLocation;
        return {
            trails: mockTrailsState.trails,
            loading: false,
            refreshing: false,
            refresh: vi.fn(),
            error: null,
            userLocation,
            locationDenied: false,
            requestLocation: vi.fn(),
            searchQuery: '',
            setSearchQuery: vi.fn(),
            filters,
            setFilters,
            resetFilters: () => setFilters({ ...DEFAULT_FILTERS }),
        };
    },
}));

vi.mock('../hooks/useFavorites', () => ({
    useFavorites: () => ({ favorites: [], toggleFavorite: vi.fn() }),
}));
vi.mock('../hooks/useHiddenTrails', () => ({
    useHiddenTrails: () => ({ hiddenSlugs: [] }),
}));
vi.mock('../hooks/useRecentlyViewed', () => ({
    useRecentlyViewed: () => ({ recentSlugs: [] }),
}));
vi.mock('../hooks/useLocations', () => ({
    useLocationTree: () => ({ tree: [] }),
}));
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({ flags: {}, loaded: true, isEnabled: () => false }),
}));
vi.mock('../hooks/useEvents', () => ({
    useEvents: () => ({ events: [], loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../hooks/useOfflineTrails', () => ({
    useOfflineTrails: () => ({ offlineSlugs: new Set<string>(), isOffline: () => false }),
}));

import { TrailList } from './TrailList';

function renderTrailList(initialPath: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const theme = createAppTheme('light');
    const history = createMemoryHistory({ initialEntries: [initialPath] });
    const utils = render(
        <HistoryRouter history={history}>
            <QueryClientProvider client={queryClient}>
                <ThemeProvider theme={theme}>
                    <TrailList />
                </ThemeProvider>
            </QueryClientProvider>
        </HistoryRouter>
    );
    return { ...utils, history };
}

describe('TrailList table-view sort <-> URL sync (#1948)', () => {
    it('list view: a bare table-field `sort` value with `dir` is read without disturbing the dropdown, and column clicks write it back (no-equivalent fallback round trip)', async () => {
        const { history } = renderTrailList('/?view=table&sort=elevationLoss&dir=desc');

        // Explicit table-only sort from the URL — no legacy equivalent, so it's read straight into
        // the table-sort state, not into filters.sortBy.
        expect((await screen.findByTestId('table-sort-field')).textContent).toBe('elevationLoss');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('desc');

        // Switch to list view: tableSortToSortOption('elevationLoss', 'desc') has no equivalent,
        // so filters.sortBy falls back to the dropdown's own default ('distance') — which the list
        // write effect treats as the default and omits from the URL entirely.
        const listButton = screen.getByRole('button', { name: 'List view' });
        await act(async () => { fireEvent.click(listButton); });

        expect(history.location.search).not.toContain('sort=');
        expect(history.location.search).not.toContain('dir=');
        expect(history.location.search).not.toContain('view=');
    });

    it('list view sort=popular, switch to table view: falls back to the table default (name, no geolocation) — no crash, no silently-wrong order (no-equivalent fallback round trip)', async () => {
        const { history } = renderTrailList('/?sort=popular');

        const tableButton = screen.getByRole('button', { name: 'Table view' });
        await act(async () => { fireEvent.click(tableButton); });

        // 'popular' has no table equivalent (no popularity column) — falls back to table's own
        // default, which without geolocation is 'name'.
        expect(screen.getByTestId('table-sort-field').textContent).toBe('name');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
        // tableSortToSortOption('name', 'asc') === 'name', a legacy token, so the permalink reads
        // as a plain `sort=name` — no `dir` param needed.
        expect(history.location.search).toContain('sort=name');
        expect(history.location.search).not.toContain('dir=');
        expect(history.location.search).toContain('view=table');
    });

    it('table view sorted by length ascending, switch to list: dropdown is correctly set to "shortest" for this overlapping field/direction', async () => {
        const { history } = renderTrailList('/?view=table');

        const lengthButton = screen.getByText('sort-by-length');
        await act(async () => { fireEvent.click(lengthButton); });

        // Clicking the length column (not previously active) sorts ascending — maps to the legacy
        // 'shortest' token, written with no `dir`.
        expect(history.location.search).toContain('sort=shortest');
        expect(history.location.search).not.toContain('dir=');

        const listButton = screen.getByRole('button', { name: 'List view' });
        await act(async () => { fireEvent.click(listButton); });

        expect(history.location.search).toContain('sort=shortest');
    });

    it('clicking the same table column twice toggles direction in the URL (elevationLoss asc -> desc)', async () => {
        const { history } = renderTrailList('/?view=table');

        const elevationLossButton = screen.getByText('sort-by-elevationLoss');
        await act(async () => { fireEvent.click(elevationLossButton); });

        expect(history.location.search).toContain('sort=elevationLoss');
        expect(history.location.search).toContain('dir=asc');

        await act(async () => { fireEvent.click(elevationLossButton); });

        expect(history.location.search).toContain('sort=elevationLoss');
        expect(history.location.search).toContain('dir=desc');
    });

    it.each(['distance', 'name', 'shortest', 'longest', 'elevation', 'popular'])(
        'list view bookmarked ?sort=%s is read as the legacy dropdown value, not a table field (no regression)',
        async (legacyValue) => {
            const { history } = renderTrailList(`/?sort=${legacyValue}`);

            // Table-sort state must stay untouched — the URL read effect must not have mistaken
            // this legacy token for a raw table SortField. The sort param round-trips unchanged
            // (identical to pre-#1948 behavior, including 'distance': since it's also the default
            // filters.sortBy, the write effect's dependency on filters.sortBy never actually
            // changes value for this one case, so that effect never re-fires to strip it — the URL
            // is left exactly as bookmarked either way, same as today).
            expect(history.location.search).not.toContain('dir=');
            expect(history.location.search).toContain(`sort=${legacyValue}`);
        }
    );
});

// #1952 review round 1: both bugs below need geolocation to resolve *after* mount (the mock's
// userLocation starts null and is flipped via mockTrailsState.setUserLocation, the same shape the
// real browser geolocation callback would produce) — the original TrailList.sortSync.test.tsx
// mock hardcoded userLocation: null for the hook's whole lifetime, so neither was reachable there.
describe('TrailList table-view sort survives geolocation resolving afterward (#1952 review)', () => {
    it('a legacy-token URL sort, already carried into table view, is not clobbered back to distance when geolocation resolves', async () => {
        renderTrailList('/?view=table&sort=shortest');

        expect(screen.getByTestId('table-sort-field').textContent).toBe('length');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');

        // Geolocation resolves while already viewing the table with this explicit sort active —
        // the effect that defaults a *fresh* table to 'distance' once geolocation arrives must not
        // fire here, since this sort was already explicitly chosen (not the table's own default).
        await act(async () => { mockTrailsState.setUserLocation?.({ lat: 64.1, lng: -21.9 }); });

        expect(screen.getByTestId('table-sort-field').textContent).toBe('length');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
    });

    it('a column click is not clobbered back to distance when geolocation resolves afterward', async () => {
        renderTrailList('/?view=table');

        const lengthButton = screen.getByText('sort-by-length');
        await act(async () => { fireEvent.click(lengthButton); });
        expect(screen.getByTestId('table-sort-field').textContent).toBe('length');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');

        await act(async () => { mockTrailsState.setUserLocation?.({ lat: 64.1, lng: -21.9 }); });

        expect(screen.getByTestId('table-sort-field').textContent).toBe('length');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
    });

    it('a raw-field URL sort, read while still in list view, is not clobbered back to distance when geolocation resolves before the first switch to table view', async () => {
        // No `view=table` here — the raw-field pin is read, but the first switch to table view
        // happens well after mount, with geolocation resolving in between.
        renderTrailList('/?sort=elevationLoss&dir=desc');

        await act(async () => { mockTrailsState.setUserLocation?.({ lat: 64.1, lng: -21.9 }); });

        const tableButton = screen.getByRole('button', { name: 'Table view' });
        await act(async () => { fireEvent.click(tableButton); });

        expect(screen.getByTestId('table-sort-field').textContent).toBe('elevationLoss');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('desc');
    });
});

// #1952 review round 1: tableSortSetFromUrl is set at mount by a raw-field URL sort regardless of
// viewMode, but only consumed on the *first* list<->table switch, however long after mount that
// happens — so it must not win over a sort the user explicitly picked from the list-view dropdown
// in the meantime.
describe('TrailList a raw-field URL sort pin does not outlive a list-view sort change made before the first switch to table view (#1952 review)', () => {
    it('list-view dropdown change before the first visit to table view wins over the stale URL pin', async () => {
        renderTrailList('/?sort=elevationLoss&dir=desc');

        // Simulate the user picking a different sort from the list-view dropdown before ever
        // switching to table view — this is filters.sortBy changing via the same setFilters the
        // real dropdown's onChange calls, just without driving the MUI Select widget directly.
        await act(async () => {
            mockTrailsState.setFilters?.(f => ({ ...f, sortBy: 'shortest' }));
        });

        const tableButton = screen.getByRole('button', { name: 'Table view' });
        await act(async () => { fireEvent.click(tableButton); });

        // Must reflect the dropdown's 'shortest' (-> length/asc), not the stale elevationLoss/desc
        // pin from mount.
        expect(screen.getByTestId('table-sort-field').textContent).toBe('length');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
    });

    it('no list-view sort change before the first visit to table view: the URL pin still applies correctly', async () => {
        renderTrailList('/?sort=elevationLoss&dir=desc');

        const tableButton = screen.getByRole('button', { name: 'Table view' });
        await act(async () => { fireEvent.click(tableButton); });

        expect(screen.getByTestId('table-sort-field').textContent).toBe('elevationLoss');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('desc');
    });
});
