// @vitest-environment jsdom
//
// #1497: backfills RTL coverage for TrailList.tsx's "Copy link" (:755-773) and "Copy list"
// (:777-804) clipboard buttons, which had zero test coverage despite the equivalent RacesPage
// buttons being covered since #1489 (RacesPage.test.tsx:236-292) — both already use the correct
// writeText().then()/.catch() pattern (fixed alongside RacesPage in #1489/#1496), this file only
// adds the missing regression guard. Follows RacesPage.test.tsx's jsdom-opt-in + RTL + vi.hoisted
// pattern; the rest of the frontend suite runs under vitest.config.ts's global `environment: 'node'`.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import { createAppTheme } from '../theme';
import type { Trail } from '../hooks/useTrails';
import type { EventSummary } from '../hooks/useEvents';

// #1681: TrailList.tsx imports 29 separate @mui/icons-material/* modules — comparable in shape to
// RacesPage.tsx's 25+, which needed #1672's testTimeout override. Measured the same way as #1672:
// this file's own module-graph import (not the test body), isolated, cost ~2.0-2.2s cold on an
// 8-core dev machine — under half of RacesPage's 4.48s. Running the full suite constrained to 2
// worker threads (simulating a CPU-starved CI runner, same method #1672 used) left this file's
// slowest individual it() at 525ms, nowhere near vitest's default 5000ms per-it() testTimeout
// (vitest.config.ts sets no override) — so #1681 concluded no vi.setConfig() override was needed.
//
// #1857: that conclusion didn't hold under heavier contention. The #1507 describe block's first
// test (mount this heavy-import component, open the Advanced Filters panel, open the Location
// Autocomplete via mouseDown, findByText the option, click it, read the Chip, click its delete
// icon, assert) does strictly more work per it() than anything #1681 measured, and a *full*
// `npx vitest run` runs every file's worker concurrently (not 2 constrained threads) — under real
// CPU contention from the rest of the suite, reproduced with `npx vitest run` while 6 CPU-saturating
// background processes competed for the machine's 8 cores: the whole it() (not
// @testing-library/dom's separate, unrelated 1000ms findBy* waitFor budget) tripped vitest's
// default 5000ms per-it() testTimeout, erroring "Test timed out in 5000ms" rather than a
// findByText "Unable to find element" — confirming the test itself, not the Autocomplete or
// findByText, was starved of wall-clock time, not of DOM content. Same fix and same scope-limiting
// reasoning as #1672/RacesPage.test.tsx:29: raise only this file's own isolated testTimeout (
// vitest.config.ts doesn't set `isolate: false`, so this never loosens the 5000ms budget anywhere
// else in the suite).
vi.setConfig({ testTimeout: 20000 });

// vitest.config.ts doesn't set `globals: true`, so @testing-library/react's automatic
// afterEach(cleanup) registration never fires — without this, a later test's screen queries can
// match leftover DOM nodes still mounted from an earlier test in this file. Mirrors
// RacesPage.test.tsx:24.
afterEach(cleanup);

// TrailList's t()/useLocalize() calls need a real, initialized i18next instance (react-i18next's
// useTranslation() otherwise falls back to raw keys) — initialized once with the real EN
// resources, same as RacesPage.test.tsx:31-36, so the assertions below exercise the same strings
// production does.
void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// TrailCard pulls in a long chain of its own hooks/components (useTickedTrails -> useAuth ->
// AuthContext, QRCodeShare's own ContentCopyIcon/CheckIcon, TrailQuickView, ElevationSparkline,
// ...) that are orthogonal to the two search-bar copy buttons under test here and would otherwise
// need their own provider/mock setup just to mount — stubbed to a bare passthrough that renders
// the trail name, same "heavy but orthogonal" precedent as RacesPage.test.tsx mocking Layout.
vi.mock('./TrailCard', () => ({
    TrailCard: ({ trail }: { trail: Trail }) => <div>{trail.name}</div>,
}));

// vi.mock factories are hoisted above regular module-level declarations, so anything they
// reference (DEFAULT_FILTERS, mockTrailsState) must live inside vi.hoisted too — a plain top-level
// const here would throw "Cannot access before initialization" once the mock factory below runs.
// mockTrailsState is mutable so individual tests can swap fixtures/filters without re-mocking;
// it's read fresh on every useTrails() call. filters.locationSlugs starts non-empty so
// activeFilterCount > 0 by default — that's what gates the "Copy link" button (TrailList.tsx:755).
const { DEFAULT_FILTERS, mockTrailsState, mockLocationsState, mockFeatureFlagsState, mockEventsState } = vi.hoisted(() => {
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
            filters: { ...defaultFilters } as Record<string, unknown>,
        },
        // #1507: mutable so the location-chip test below can flip on `locations_page` and seed a
        // location tree without disturbing every other test in this file, which relies on the
        // Advanced Filters "Location" Autocomplete (TrailList.tsx:840) staying unrendered — it's
        // gated on both `isEnabled('locations_page')` and a non-empty locationMenuItems list.
        mockLocationsState: {
            locationsPageEnabled: false,
            tree: [] as { slug: string; name: string; nameEn: string | null; totalTrailsCount: number; children: unknown[] }[],
            // #2026: useLocationTree() also returns `loading` (TrailList.tsx reads it as
            // locationTreeLoading) — mutable alongside `tree` so the loading-placeholder test below
            // can flip it without disturbing every other test in this file, which relies on the
            // tree staying settled (loading: false).
            loading: false,
        },
        // #1938: the next-events carousel card test needs 'discovery_carousel' and 'races_page'
        // on, independent of locationsPageEnabled above — a plain Set so each test can flip just
        // the flags it needs without disturbing the rest of this file's isEnabled('locations_page')
        // callers.
        mockFeatureFlagsState: {
            enabledFlags: new Set<string>(),
        },
        // #1938: mutable so the next-events carousel test can seed a competition without
        // disturbing every other test in this file, which relies on useEvents() staying empty.
        mockEventsState: {
            events: [] as unknown[],
        },
    };
});

// #1938: minimal EventSummary factory for the next-events carousel card test below — mirrors
// EventTableView.test.tsx's makeEvent, trimmed to just the fields resolveCarouselSortDate/
// upcomingCompetitions (TrailList.tsx:240-251) actually read.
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
        locationName: null,
        locationSlug: null,
        scheduleRule: null,
        socialLinks: null,
        nextEditionDate: '2026-12-15',
        daysUntil: 17,
        displayDate: '2026-12-15',
        editionCount: 1,
        distances: null,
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

vi.mock('../hooks/useTrails', () => ({
    ALL_ACTIVITY_TYPES: ['TrailRunning', 'Running', 'Hiking', 'Cycling', 'FunRun', 'ObstacleCourse', 'CrossCountryRun'],
    DEFAULT_FILTERS,
    useTrendingTrails: () => ({ trending: [] }),
    useTrails: () => ({
        trails: mockTrailsState.trails,
        loading: false,
        refreshing: false,
        refresh: vi.fn(),
        error: null,
        userLocation: null,
        locationDenied: false,
        requestLocation: vi.fn(),
        searchQuery: '',
        setSearchQuery: vi.fn(),
        filters: mockTrailsState.filters,
        setFilters: vi.fn(),
        resetFilters: vi.fn(),
    }),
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
    useLocationTree: () => ({ tree: mockLocationsState.tree, loading: mockLocationsState.loading }),
}));
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({
        flags: {},
        loaded: true,
        isEnabled: (flag: string) => flag === 'locations_page'
            ? mockLocationsState.locationsPageEnabled
            : mockFeatureFlagsState.enabledFlags.has(flag),
    }),
}));
vi.mock('../hooks/useEvents', () => ({
    useEvents: () => ({ events: mockEventsState.events, loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../hooks/useOfflineTrails', () => ({
    useOfflineTrails: () => ({ offlineSlugs: new Set<string>(), isOffline: () => false }),
}));

import { TrailList } from './TrailList';

function renderTrailList() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const theme = createAppTheme('light');
    // #2026: buildTree() is called fresh for both the initial render() and a later rerenderSame()
    // call — rerender() with the exact same cached element object doesn't re-invoke descendant
    // function components' hooks at all (RTL/React convention), so a brand-new element tree is
    // needed to re-run the mocked useLocationTree() after mockLocationsState.loading flips.
    // Mirrors RacesPage.test.tsx's renderRacesPage/buildTree (added in #2017 round 3).
    const buildTree = () => (
        <MemoryRouter initialEntries={['/']}>
            <QueryClientProvider client={queryClient}>
                <ThemeProvider theme={theme}>
                    <TrailList />
                </ThemeProvider>
            </QueryClientProvider>
        </MemoryRouter>
    );
    const utils = render(buildTree());
    return { ...utils, rerenderSame: () => utils.rerender(buildTree()) };
}

// #1497: navigator.clipboard.writeText(...) is a Promise-returning API; both buttons already
// pipe it through .then()/.catch() (fixed in #1489/#1496, confirmed at TrailList.tsx:761-765 and
// :792-796), but had no regression test guarding against a future reintroduction of the earlier
// bug where a rejected promise still flipped the UI to the "copied" checkmark. Same technique as
// RacesPage.test.tsx:242-292: stub writeText to reject and assert CheckIcon never appears while
// the pre-copy icon (ContentCopyIcon / FormatListBulletedIcon) stays put.
describe('TrailList copy buttons do not show success on a rejected clipboard write (#1497)', () => {
    afterEach(() => {
        // @ts-expect-error -- test-only override of a browser API jsdom doesn't implement
        delete navigator.clipboard;
    });

    function stubRejectingClipboard() {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
            configurable: true,
        });
    }

    it('Copy link button keeps the pre-copy icon when writeText rejects', async () => {
        stubRejectingClipboard();
        mockTrailsState.trails = [makeTrail()];
        // Non-empty locationSlugs makes activeFilterCount > 0, which is what gates the Copy link
        // button (TrailList.tsx:755).
        mockTrailsState.filters = { ...DEFAULT_FILTERS, locationSlugs: ['reykjavik'] };
        renderTrailList();

        const copyIcon = screen.getByTestId('ContentCopyIcon');
        const copyButton = copyIcon.closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            // Flush the rejected microtask through the .catch() handler.
            await Promise.resolve().catch(() => {});
        });

        expect(screen.queryByTestId('CheckIcon')).toBeNull();
        expect(screen.getByTestId('ContentCopyIcon')).not.toBeNull();
    });

    it('Copy list button keeps the pre-copy icon when writeText rejects', async () => {
        stubRejectingClipboard();
        mockTrailsState.trails = [makeTrail()];
        // #1483: the Copy list button only needs a non-empty result set, not activeFilterCount > 0
        // (TrailList.tsx:777) — default (no active filters) is deliberate here.
        mockTrailsState.filters = { ...DEFAULT_FILTERS };
        renderTrailList();

        const listIcon = screen.getByTestId('FormatListBulletedIcon');
        const listButton = listIcon.closest('button');
        expect(listButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(listButton!);
            await Promise.resolve().catch(() => {});
        });

        expect(screen.queryByTestId('CheckIcon')).toBeNull();
        expect(screen.getByTestId('FormatListBulletedIcon')).not.toBeNull();
    });
});

// #1497 round 1 review: the reject-path tests above only prove the buttons don't show a false
// positive — they don't prove the success state ever renders at all. These cover the resolve
// path so a regression that broke the "copied" checkmark entirely (not just the reject-path
// bug) would also be caught.
describe('TrailList copy buttons show the copied checkmark when writeText resolves (#1497)', () => {
    // #1521: each handler arms a real 2000ms setTimeout (TrailList.tsx:784/:815) to reset the
    // checkmark back to the copy icon. Without fake timers that setTimeout is still live when the
    // test returns, leaking into later tests/files. Fake timers here, advanced past 2000ms and torn
    // down in afterEach, so nothing outlives the test.
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        // @ts-expect-error -- test-only override of a browser API jsdom doesn't implement
        delete navigator.clipboard;
        vi.useRealTimers();
    });

    function stubResolvingClipboard() {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: vi.fn().mockResolvedValue(undefined) },
            configurable: true,
        });
    }

    it('Copy link button swaps to CheckIcon when writeText resolves', async () => {
        stubResolvingClipboard();
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS, locationSlugs: ['reykjavik'] };
        renderTrailList();

        const copyButton = screen.getByTestId('ContentCopyIcon').closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            // Flush the resolved microtask through the .then() handler.
            await Promise.resolve();
        });

        expect(screen.getByTestId('CheckIcon')).not.toBeNull();
        expect(screen.queryByTestId('ContentCopyIcon')).toBeNull();

        // Run the 2000ms reset timer (TrailList.tsx:784) to completion inside act() — the
        // callback calls setLinkCopied(false), a React state update — so nothing is left pending
        // once the test returns.
        await act(async () => {
            vi.advanceTimersByTime(2000);
        });
    });

    it('Copy list button swaps to CheckIcon when writeText resolves', async () => {
        stubResolvingClipboard();
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };
        renderTrailList();

        const listButton = screen.getByTestId('FormatListBulletedIcon').closest('button');
        expect(listButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(listButton!);
            await Promise.resolve();
        });

        expect(screen.getByTestId('CheckIcon')).not.toBeNull();
        expect(screen.queryByTestId('FormatListBulletedIcon')).toBeNull();

        // Run the 2000ms reset timer (TrailList.tsx:815) to completion inside act() — same
        // reasoning as the Copy link test above.
        await act(async () => {
            vi.advanceTimersByTime(2000);
        });
    });
});

// #1507: the selected-location Chip's delete ("x") icon had a sub-44px tap target at 375px.
// Review round 1 tried a ::before overlay on `.MuiChip-deleteIcon` plus `overflow: hidden` on the
// chip root to stop it bleeding onto a neighbouring chip — but that clipped the overlay back down
// to the chip's own ~24px box, defeating the 44px goal jsdom's fireEvent.click couldn't catch
// (it skips layout/overflow clipping entirely). Round 2's real fix grows the chip itself
// (minHeight: 44, the same floor FILTER_CHIP_SX uses for the Advanced Filters toggle pills per
// #1487/PR #1505) and gives the delete icon a real 44x44 `Box` wrapper as a normal flex child —
// so the enlarged hit area is counted in the chip's own width and can never overflow onto a
// neighbour, no clipping hack required. jsdom still doesn't run layout, so pixel-accurate hit-area
// size can't be asserted here — this guards the behavior instead: selecting a location renders a
// removable Chip, and clicking its delete icon (now the wrapper `Box`, found the same way via the
// `CancelIcon` glyph's testid since clicks bubble to the wrapper) still removes it and clears the
// Autocomplete's selection, proving the markup change didn't break `renderTags`/`handleLocationSelect`.
describe('TrailList location filter Chip delete icon (#1507)', () => {
    afterEach(() => {
        mockLocationsState.locationsPageEnabled = false;
        mockLocationsState.tree = [];
    });

    it('selecting a location renders a Chip, and clicking its delete icon removes it', async () => {
        mockLocationsState.locationsPageEnabled = true;
        mockLocationsState.tree = [
            { slug: 'capital-region', name: 'Capital Region', nameEn: null, totalTrailsCount: 5, children: [] },
        ];
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };
        renderTrailList();

        // The Location Autocomplete lives inside the Advanced Filters panel, collapsed by default.
        fireEvent.click(screen.getByRole('button', { name: 'filters' }));

        const input = screen.getByLabelText('Location');
        fireEvent.mouseDown(input);
        const option = await screen.findByText('Capital Region');
        fireEvent.click(option);

        expect(screen.getByText('Capital Region')).not.toBeNull();
        const deleteIcon = screen.getByTestId('CancelIcon');

        fireEvent.click(deleteIcon);

        expect(screen.queryByText('Capital Region')).toBeNull();
    });

    // With only one chip rendered, the test above can't catch an overlapping-hit-box regression
    // — e.g. if a future change went back to an overlay that bled past its own chip and stole a
    // neighbour's tap. jsdom doesn't lay out boxes, so pixel-level overlap can't be asserted
    // directly; this instead pins each delete icon to its own Chip's DOM subtree (not the next
    // chip's) and confirms clicking one only ever removes that chip, leaving its neighbour
    // untouched — the behavior the round-2 `Box` wrapper (TrailList.tsx, `deleteIcon` prop) keeps
    // guaranteed by construction, since the hit area is part of this chip's own layout box and
    // never needs to overflow into the next one.
    it('with two selected locations, deleting one chip leaves the other intact', async () => {
        mockLocationsState.locationsPageEnabled = true;
        mockLocationsState.tree = [
            { slug: 'capital-region', name: 'Capital Region', nameEn: null, totalTrailsCount: 5, children: [] },
            { slug: 'south', name: 'South', nameEn: null, totalTrailsCount: 3, children: [] },
        ];
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };
        renderTrailList();

        fireEvent.click(screen.getByRole('button', { name: 'filters' }));

        const input = screen.getByLabelText('Location');
        fireEvent.mouseDown(input);
        fireEvent.click(await screen.findByText('Capital Region'));
        fireEvent.mouseDown(input);
        fireEvent.click(await screen.findByText('South'));

        expect(screen.getByText('Capital Region')).not.toBeNull();
        expect(screen.getByText('South')).not.toBeNull();

        // Each Chip (getTagProps) owns exactly one CancelIcon; find the one that lives inside
        // "South"'s own chip, not "Capital Region"'s, and confirm deleting it is scoped correctly.
        const southChip = screen.getByText('South').closest('.MuiChip-root');
        expect(southChip).not.toBeNull();
        const southDeleteIcon = southChip!.querySelector('[data-testid="CancelIcon"]');
        expect(southDeleteIcon).not.toBeNull();

        fireEvent.click(southDeleteIcon!);

        expect(screen.queryByText('South')).toBeNull();
        expect(screen.getByText('Capital Region')).not.toBeNull();
    });
});

// #2026: the Location filter used to be gated on `locationsPageEnabled && locationMenuItems.length
// > 0`, so it was absent from the DOM entirely (not just disabled) until the tree resolved —
// opening the advanced-filters panel on a cold cache showed no Location control at all. Same bug,
// same fix pattern as RacesPage.tsx's #2019 (PR #2025, commit 004f226d): the control's slot renders
// unconditionally once locationsPageEnabled is on — a disabled TextField shell while
// locationTreeLoading is true, swapped for the real interactive Autocomplete once it resolves.
describe('TrailList location filter renders a disabled placeholder while the tree loads (#2026)', () => {
    afterEach(() => {
        mockLocationsState.locationsPageEnabled = false;
        mockLocationsState.tree = [];
        mockLocationsState.loading = false;
    });

    it('shows a disabled Location field (not an absent one) before the tree resolves, then an enabled Autocomplete after', async () => {
        mockLocationsState.locationsPageEnabled = true;
        mockLocationsState.tree = [];
        mockLocationsState.loading = true;
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };

        const { rerenderSame } = renderTrailList();

        // The Location control only renders inside the Advanced Filters panel.
        fireEvent.click(screen.getByRole('button', { name: 'filters' }));

        // Present and disabled, not absent — this is the regression: querying for the field must
        // find something, and that something must be non-interactive while the tree is cold.
        const loadingField = await screen.findByLabelText('Location') as HTMLInputElement;
        expect(loadingField.disabled).toBe(true);
        // The disabled placeholder is a plain TextField, not the Autocomplete — no
        // MuiAutocomplete-rooted control yet, so a user can't open a dropdown that has nothing
        // loaded into it.
        expect(document.querySelector('.MuiAutocomplete-root')).toBeNull();

        // Tree resolves with real data.
        act(() => {
            mockLocationsState.tree = [
                { slug: 'capital-region', name: 'Capital Region', nameEn: null, totalTrailsCount: 5, children: [] },
            ];
            mockLocationsState.loading = false;
        });
        act(() => { rerenderSame(); });

        await waitFor(() => {
            const resolvedField = screen.getByLabelText('Location') as HTMLInputElement;
            expect(resolvedField.disabled).toBe(false);
        });
        // Now the real Autocomplete is in place.
        expect(document.querySelector('.MuiAutocomplete-root')).not.toBeNull();
    });
});

// #1524: linkCopiedTimer/listCopiedTimer (TrailList.tsx:157/159) armed a real 2000ms setTimeout
// on a successful copy but were never cleared on unmount — so unmounting within that window left
// the timer live, and its callback's setLinkCopied/setListCopied(false) then fired a React "state
// update on an unmounted component" warning (surfaced via console.error). Fake timers so the
// still-pending callback can be advanced to past 2000ms *after* unmount, inside the same act()
// call, without waiting on real wall-clock time.
describe('TrailList copy buttons do not leak timer state updates after unmount (#1524)', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
    let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.useFakeTimers();
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        // @ts-expect-error -- test-only override of a browser API jsdom doesn't implement
        delete navigator.clipboard;
        consoleErrorSpy.mockRestore();
        consoleWarnSpy.mockRestore();
        vi.useRealTimers();
    });

    function stubResolvingClipboard() {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: vi.fn().mockResolvedValue(undefined) },
            configurable: true,
        });
    }

    it('Copy link button: unmounting right after a successful copy logs no console error/warn', async () => {
        stubResolvingClipboard();
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS, locationSlugs: ['reykjavik'] };
        const { unmount } = renderTrailList();

        const copyButton = screen.getByTestId('ContentCopyIcon').closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            await Promise.resolve();
        });

        unmount();

        // The pre-#1524 bug only surfaces once the orphaned 2000ms timer actually fires.
        await act(async () => {
            vi.advanceTimersByTime(2000);
        });

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(consoleWarnSpy).not.toHaveBeenCalled();
    });

    it('Copy list button: unmounting right after a successful copy logs no console error/warn', async () => {
        stubResolvingClipboard();
        mockTrailsState.trails = [makeTrail()];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };
        const { unmount } = renderTrailList();

        const listButton = screen.getByTestId('FormatListBulletedIcon').closest('button');
        expect(listButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(listButton!);
            await Promise.resolve();
        });

        unmount();

        await act(async () => {
            vi.advanceTimersByTime(2000);
        });

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(consoleWarnSpy).not.toHaveBeenCalled();
    });
});

// #1938: the next-events carousel card (TrailList.tsx:1421-1466) previously navigated only via
// the <Card>'s own onClick — no <a> anywhere on it, so right-click "open in new tab" / middle-click
// had nothing to attach to. The card now renders as a real anchor via `component={RouterLink}`.
describe('TrailList next-events carousel card renders as a real anchor (#1938)', () => {
    afterEach(() => {
        mockFeatureFlagsState.enabledFlags.clear();
        mockEventsState.events = [];
    });

    it('renders the carousel card as an <a href="/events/<slug>">', () => {
        mockFeatureFlagsState.enabledFlags.add('discovery_carousel');
        mockFeatureFlagsState.enabledFlags.add('races_page');
        mockEventsState.events = [makeEvent({ slug: 'winter-run', name: 'Winter Run' })];
        mockTrailsState.trails = [];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };

        const { container } = renderTrailList();

        const link = container.querySelector('a[href="/events/winter-run"]');
        expect(link).not.toBeNull();
        expect(link!.textContent).toContain('Winter Run');
    });

    it('left-click on the carousel card navigates via history.push, not a full page reload', () => {
        mockFeatureFlagsState.enabledFlags.add('discovery_carousel');
        mockFeatureFlagsState.enabledFlags.add('races_page');
        mockEventsState.events = [makeEvent({ slug: 'winter-run', name: 'Winter Run' })];
        mockTrailsState.trails = [];
        mockTrailsState.filters = { ...DEFAULT_FILTERS };

        const { container } = renderTrailList();

        const link = container.querySelector('a[href="/events/winter-run"]') as HTMLAnchorElement;
        // A real client-side navigation doesn't throw jsdom's "Not implemented: navigation" error
        // the way an un-prevented full-page <a> click would; react-router's Link intercepts it.
        expect(() => fireEvent.click(link)).not.toThrow();
    });
});
