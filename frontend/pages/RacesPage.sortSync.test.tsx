// @vitest-environment jsdom
//
// #1953: the list-view sort dropdown (RacesPage.tsx) and the table view (EventTableView.tsx) each
// owned a fully independent sort state — neither round-tripped through the URL, and switching
// views lost whatever sort was active. This file covers the fix end-to-end: RacesPage now owns a
// single sortField/sortDir pair (table-field vocabulary), shared with the `sort`/`dir` URL params
// and derived into the dropdown's 3 named options via eventSort.ts. Follows
// TrailList.sortSync.test.tsx's (#1948) precedent of mocking the table view out with a thin
// stand-in that exposes its controlled props as text plus a button per onSortChange case, rather
// than mounting the real (heavier) table.
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter, UNSAFE_createMemoryHistory as createMemoryHistory } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import { createAppTheme } from '../theme';
import type { EventSummary } from '../hooks/useEvents';

afterEach(cleanup);

beforeEach(() => {
    // RacesPage's viewMode useState initializer falls back to localStorage('utanvega-events-view-mode')
    // when the `view` URL param is absent — real jsdom localStorage persists across tests in this
    // file, so without clearing it, whichever viewMode a previous test last toggled to leaks into
    // every test that follows. Mirrors TrailList.sortSync.test.tsx's equivalent beforeEach.
    localStorage.clear();
});

void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

vi.mock('../components/Layout', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

const { mockEvents } = vi.hoisted(() => ({
    mockEvents: { current: [] as EventSummary[] },
}));

vi.mock('../hooks/useEvents', () => ({
    useEvents: () => ({ events: mockEvents.current, loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({ flags: {}, loaded: true, isEnabled: () => true }),
}));
vi.mock('../hooks/useFavoriteEvents', () => ({
    useFavoriteEvents: () => ({ favoriteEvents: [], toggleFavoriteEvent: vi.fn(), isFavoriteEvent: () => false }),
}));
vi.mock('../hooks/useIcelandicHolidays', () => ({
    useIcelandicHolidays: () => ({ getHolidays: () => [], isHoliday: () => false }),
}));
// #2015: see RacesPage.test.tsx's identical mock comment — avoids a real network call from the
// location filter's new useLocationTree() call.
vi.mock('../hooks/useLocations', () => ({
    useLocationTree: () => ({ tree: [], loading: false }),
}));

// A minimal stand-in for the real EventTableView — exposes the controlled sortField/sortDir props
// it receives as text, and buttons that call onSortChange the same way the real column
// TableSortLabels do, so tests can drive the lifted sort state without mounting the real table
// (which pulls in react-leaflet-free but still heavy row-rendering logic orthogonal to this file).
vi.mock('../components/EventTableView', () => ({
    default: ({ sortField, sortDir, onSortChange }: { sortField: string; sortDir: string; onSortChange: (field: string) => void }) => (
        <div data-testid="event-table-view">
            <span data-testid="table-sort-field">{sortField}</span>
            <span data-testid="table-sort-dir">{sortDir}</span>
            <button onClick={() => onSortChange('name')}>sort-by-name</button>
            <button onClick={() => onSortChange('locationName')}>sort-by-locationName</button>
        </div>
    ),
}));

import RacesPage from './RacesPage';

function makeEvent(overrides: Partial<EventSummary> = {}): EventSummary {
    return {
        id: overrides.slug ?? 'event-1',
        name: 'Event',
        nameEn: null,
        slug: 'event-1',
        description: null,
        descriptionEn: null,
        type: 'Single',
        activityType: 'Running',
        activityTypes: null,
        status: 'Published',
        organizerId: null,
        organizerName: null,
        organizerNameEn: null,
        organizerWebsite: null,
        organizerSlug: null,
        alertMessage: null,
        alertMessageEn: null,
        alertSeverity: null,
        locationId: null,
        // #1953: left null (unlike RacesPage.test.tsx's own makeEvent fixture) so the Advanced
        // Filters panel's location Autocomplete doesn't render — that Autocomplete's input also
        // carries role="combobox", which would otherwise collide with screen.getByRole('combobox')
        // below (the sort dropdown is the only combobox these tests care about).
        locationName: null,
        locationSlug: null,
        scheduleRule: null,
        socialLinks: null,
        nextEditionDate: '2026-11-15',
        daysUntil: 10,
        displayDate: '2026-11-15',
        editionCount: 1,
        distances: [{ label: '10 km', ticketStatus: null }],
        registrationUrl: null,
        registrationStatus: null,
        registrationOpens: null,
        registrationCloses: null,
        resultsUrl: null,
        galleries: [],
        certifications: null,
        youtubeUrl: null,
        championshipCategories: null,
        itraPoints: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: null,
        seriesRaces: null,
        recentlyCompletedSeriesRace: null,
        gpxPointLat: null,
        gpxPointLng: null,
        isMountainRace: false,
        endDisplayDate: null,
        editionStatus: null,
        editionEffectiveCancelled: false,
        ...overrides,
    };
}

function renderRacesPage(initialPath: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const theme = createAppTheme('light');
    // v5Compat: true — react-router-dom v7's createMemoryHistory() only invokes the listener
    // unstable_HistoryRouter subscribes with (and therefore only triggers a re-render) on
    // push/replace when this is set; without it, `history.location` itself still mutates (so a
    // direct `history.location.search` read looks correct) but RacesPage never re-renders to see
    // it, silently desyncing every assertion that depends on a second navigation reading back
    // state the first one wrote. TrailList.sortSync.test.tsx's (#1948) equivalent tests don't hit
    // this because viewMode there is its own useState, not re-derived from searchParams on every
    // render the way RacesPage.tsx's is.
    const history = createMemoryHistory({ initialEntries: [initialPath], v5Compat: true });
    const utils = render(
        <HistoryRouter history={history}>
            <QueryClientProvider client={queryClient}>
                <ThemeProvider theme={theme}>
                    <RacesPage mode="light" onToggleMode={() => {}} />
                </ThemeProvider>
            </QueryClientProvider>
        </HistoryRouter>
    );
    return { ...utils, history };
}

describe('RacesPage list-view sort dropdown <-> URL sync (#1953)', () => {
    it('picking "Name" from the dropdown writes sort=name&dir=asc to the URL, using table-field vocabulary', async () => {
        mockEvents.current = [makeEvent()];
        const { history } = renderRacesPage('/events');

        fireEvent.mouseDown(screen.getByRole('combobox'));
        await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Name (A–Ö)' })); });

        expect(history.location.search).toContain('sort=name');
        expect(history.location.search).toContain('dir=asc');
    });

    it('loading ?sort=daysUntil&dir=asc directly shows "Date" selected in the dropdown (the shared default)', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events?sort=daysUntil&dir=asc');

        expect(screen.getByRole('combobox').textContent).toContain('Date');
        // The default is skipped from the URL by the write effect — round-trips to a clean URL.
        await act(async () => { await Promise.resolve(); });
    });

    it('a bookmarked table-only field (e.g. locationName) falls back to "Date" in the dropdown without erroring', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events?sort=locationName&dir=asc');

        expect(screen.getByRole('combobox').textContent).toContain('Date');
    });
});

describe('RacesPage table-view column clicks <-> URL sync (#1953)', () => {
    it('clicking a column (via the mocked onSortChange) writes the raw field + dir to the URL', async () => {
        mockEvents.current = [makeEvent()];
        const { history } = renderRacesPage('/events?view=table');

        // EventTableView is lazy-loaded (RacesPage.tsx's `lazy(() => import(...))`) — even mocked,
        // the dynamic import resolves asynchronously, so the Suspense fallback renders first.
        const nameButton = await screen.findByText('sort-by-name');
        await act(async () => { fireEvent.click(nameButton); });

        expect(history.location.search).toContain('sort=name');
        expect(history.location.search).toContain('dir=asc');
    });

    it('clicking the same column twice toggles direction in the URL (name asc -> desc)', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events?view=table');

        const nameButton = await screen.findByText('sort-by-name');
        await act(async () => { fireEvent.click(nameButton); });
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');

        await act(async () => { fireEvent.click(nameButton); });
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('desc');
    });

    it('loading ?view=table&sort=daysUntil&dir=asc directly sorts the table by daysUntil ascending', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events?view=table&sort=daysUntil&dir=asc');

        expect((await screen.findByTestId('table-sort-field')).textContent).toBe('daysUntil');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
    });
});

describe('RacesPage sort round-trips across the list<->table view switch (#1953)', () => {
    it('list view sorted by "Name", switched to table view: lands on the name column, ascending', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events');

        fireEvent.mouseDown(screen.getByRole('combobox'));
        await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Name (A–Ö)' })); });

        const tableButton = screen.getByRole('button', { name: 'Table view' });
        await act(async () => { fireEvent.click(tableButton); });

        expect((await screen.findByTestId('table-sort-field')).textContent).toBe('name');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
    });

    it('table view sorted by a table-only column (locationName), switched to list view: dropdown falls back to "Date" without erroring', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events?view=table');

        const locationButton = await screen.findByText('sort-by-locationName');
        await act(async () => { fireEvent.click(locationButton); });
        expect(screen.getByTestId('table-sort-field').textContent).toBe('locationName');

        const listButton = screen.getByRole('button', { name: 'List view' });
        await act(async () => { fireEvent.click(listButton); });

        expect(screen.getByRole('combobox').textContent).toContain('Date');
    });

    it('list view left at its default ("Date"), switched to table view: lands on daysUntil ascending', async () => {
        mockEvents.current = [makeEvent()];
        renderRacesPage('/events');

        const tableButton = screen.getByRole('button', { name: 'Table view' });
        await act(async () => { fireEvent.click(tableButton); });

        expect((await screen.findByTestId('table-sort-field')).textContent).toBe('daysUntil');
        expect(screen.getByTestId('table-sort-dir').textContent).toBe('asc');
    });
});
