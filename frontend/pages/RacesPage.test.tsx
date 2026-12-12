// @vitest-environment jsdom
//
// #1235: backfills test coverage for #1026's URL<->state hydration/sync effects
// (RacesPage.tsx:274-316 and :319-352), which previously had zero automated coverage — only the
// pure `eventFiltersEqual` helper they lean on is unit-tested (eventFilters.test.ts). Follows
// TrailMapView.test.tsx's jsdom-opt-in + RTL + vi.hoisted pattern; the rest of the frontend suite
// runs under vitest.config.ts's global `environment: 'node'`.
import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, useNavigate, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import { createAppTheme } from '../theme';
import type { EventSummary } from '../hooks/useEvents';
import type { LocationTreeNode } from '../hooks/useLocations';

// #1672: RacesPage.tsx pulls in 25+ separate @mui/icons-material/* modules plus MUI core,
// react-query, react-i18next, and qrcode.react — isolated, this file's own module-graph import
// (not the test body) measured 4.48s cold on an 8-core dev machine; constraining the suite to 2
// worker threads (simulating a CPU-starved CI runner) pushed individual it()s in this file up to
// ~1.4s and PR #1671 observed this file's import step alone cost 10-28s in a real full-suite CI
// run. vitest's default per-it() testTimeout is 5000ms (vitest.config.ts sets no override), so
// under enough contention any test here — not just the slow one spotted in #1671 — can trip it.
// vi.setConfig() only touches this file's own isolated test context (vitest.config.ts doesn't set
// `isolate: false`), so this doesn't loosen the 5000ms budget anywhere else in the suite.
vi.setConfig({ testTimeout: 20000 });

// vitest.config.ts doesn't set `globals: true`, so @testing-library/react's automatic
// afterEach(cleanup) registration never fires — without this, a later test's screen queries can
// match leftover DOM nodes still mounted from an earlier test in this file. Mirrors
// TrailMapView.test.tsx:20.
afterEach(cleanup);

// #2017 round 3: reset the mutable useLocationTree mock to its safe default (settled, empty
// tree) before every test — only the tree-loading-transition test below overrides it, and must
// not leak a `loading: true` state into any other test in this file.
beforeEach(() => {
    mockLocationTree.current = { tree: [], loading: false };
    mockFlagsEnabled.current = true;
});

// RacesPage's t()/useLocalize() calls need a real, initialized i18next instance (react-i18next's
// useTranslation() otherwise falls back to raw keys, e.g. `t('races.months', { returnObjects:
// true })` would return the key string instead of an array, breaking the month-chip rendering
// below it) — initialized once with the real EN resources rather than a hand-rolled stub, so the
// hydration/sync tests below exercise the same strings production does.
void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// #1299/#1303's TrailMapView.test.tsx precedent mocks out components/hooks that are heavy but
// orthogonal to what's under test; Layout pulls in useMediaQuery (jsdom has no window.matchMedia
// implementation, so a real Layout render throws) plus a dozen more data-fetching hooks
// (useHeaderWeather, useInstallPrompt, useLoginEnabled, ...) that have nothing to do with the
// hydration/sync effects this file targets. Mocked to a bare passthrough so RacesPage's own
// content — the thing under test — still renders.
vi.mock('../components/Layout', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

const { mockEvents } = vi.hoisted(() => ({
    // Mutable so individual tests can swap fixtures without re-mocking; mockEvents.current is read
    // fresh on every useEvents() call below.
    mockEvents: { current: [] as EventSummary[] },
}));

vi.mock('../hooks/useEvents', () => ({
    useEvents: () => ({ events: mockEvents.current, loading: false, error: null, refresh: vi.fn() }),
}));
// #2016: mutable (mirrors mockLocationTree below) so the tag-chip disabled-flag test can flip
// isEnabled() to false for just that one test, then every other test in this file — which relies
// on the pre-existing default-true behavior for unrelated flags (resale_tickets, random_quote,
// etc.) — gets it reset back by the beforeEach below.
const { mockFlagsEnabled } = vi.hoisted(() => ({ mockFlagsEnabled: { current: true } }));
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({ flags: {}, loaded: true, isEnabled: () => mockFlagsEnabled.current }),
}));
vi.mock('../hooks/useFavoriteEvents', () => ({
    useFavoriteEvents: () => ({ favoriteEvents: [], toggleFavoriteEvent: vi.fn(), isFavoriteEvent: () => false }),
}));
vi.mock('../hooks/useIcelandicHolidays', () => ({
    useIcelandicHolidays: () => ({ getHolidays: () => [], isHoliday: () => false }),
}));
// #2015: RacesPage now calls useLocationTree() for the location filter's tree-derived options —
// defaults to an empty, settled tree (same precedent as TrailList.test.tsx/TrailList.sortSync.
// test.tsx) so this file's hydration/sync tests, which don't exercise the location filter, don't
// also make a real network call against /api/v1/locations/tree.
// #2017 round 3: mutable (mirrors mockEvents above) so the tree-loading-transition test below can
// simulate a cold cache (loading: true, tree: []) at mount, then flip to loading: false with real
// data — exercising the exact true→false transition the round-2 regression was in.
const { mockLocationTree } = vi.hoisted(() => ({
    mockLocationTree: { current: { tree: [] as LocationTreeNode[], loading: false } },
}));
vi.mock('../hooks/useLocations', () => ({
    useLocationTree: () => mockLocationTree.current,
}));

// #1235 test 2 (no ping-pong): react-router-dom's real useSearchParams is kept (the hydration/sync
// effects under test must actually run against it), but its setter is wrapped so the test can
// count how many times RacesPage actually calls setSearchParams — the observable proxy for "did
// the URL<->state dance settle or loop".
const { setSearchParamsSpy } = vi.hoisted(() => ({ setSearchParamsSpy: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router-dom')>();
    return {
        ...actual,
        useSearchParams: (...args: Parameters<typeof actual.useSearchParams>) => {
            const [params, setParams] = actual.useSearchParams(...args);
            const wrappedSetParams: typeof setParams = (...setArgs) => {
                setSearchParamsSpy(...setArgs);
                return setParams(...setArgs);
            };
            return [params, wrappedSetParams] as const;
        },
    };
});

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
        locationName: 'Reykjavik',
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

const runningEvent = makeEvent({
    id: 'event-running', slug: 'midnight-sun-run', name: 'Midnight Sun Run',
    activityType: 'Running', daysUntil: 10, displayDate: '2026-11-15', nextEditionDate: '2026-11-15',
});
const trailEvent = makeEvent({
    id: 'event-trail', slug: 'laugavegur-ultra', name: 'Laugavegur Ultra',
    activityType: 'TrailRunning', daysUntil: 20, displayDate: '2026-11-25', nextEditionDate: '2026-11-25',
});

function NavigateCapture({ navigateRef }: { navigateRef: { current: ((to: string) => void) | null } }) {
    const navigate = useNavigate();
    // Assigned in an effect, not during render — a ref write during render is a React lint error
    // (react-hooks/refs) even though it's otherwise harmless here (navigateRef itself isn't read
    // until after the initial render, from inside an `act()` call in the tests below).
    useEffect(() => { navigateRef.current = navigate; }, [navigate, navigateRef]);
    return null;
}

// #1925: captures the router's current pathname so a test can click a rendered <a> (the
// CardActionArea's RouterLink) and confirm history actually moved, without needing a second
// matched <Route> for the destination to render into.
// #2017 round 3: also captures `.search` (optional, unused by pre-existing tests) so the new
// tree-loading-transition test below can assert on the `locations` query param directly, without
// its own parallel render helper.
function LocationCapture({ pathnameRef, searchRef }: { pathnameRef: { current: string | null }; searchRef?: { current: string } }) {
    const location = useLocation();
    useEffect(() => {
        pathnameRef.current = location.pathname;
        if (searchRef) searchRef.current = location.search;
    }, [location.pathname, location.search, pathnameRef, searchRef]);
    return null;
}

function renderRacesPage(initialPath: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const theme = createAppTheme('light');
    const navigateRef: { current: ((to: string) => void) | null } = { current: null };
    const pathnameRef: { current: string | null } = { current: null };
    const searchRef: { current: string } = { current: '' };
    // #2017 round 3: buildTree() is called fresh for both the initial render() and a later
    // rerenderSame() call — rerender() needs a newly-constructed element each time (RTL/React
    // convention: calling rerender() with the exact same cached element object, once observed,
    // does not re-invoke descendant function components' hooks at all, since nothing about the
    // element graph looks different to reconcile — a brand-new element tree, even one that's
    // deeply identical in props, always forces a full re-render pass). This re-invokes every hook
    // (including the mocked useLocationTree()) without remounting or disturbing MemoryRouter's
    // history (initialEntries only matters on first mount).
    const buildTree = () => (
        <MemoryRouter initialEntries={[initialPath]}>
            <QueryClientProvider client={queryClient}>
                <ThemeProvider theme={theme}>
                    <NavigateCapture navigateRef={navigateRef} />
                    <LocationCapture pathnameRef={pathnameRef} searchRef={searchRef} />
                    <RacesPage mode="light" onToggleMode={() => {}} />
                </ThemeProvider>
            </QueryClientProvider>
        </MemoryRouter>
    );
    const utils = render(buildTree());
    return { ...utils, navigateRef, pathnameRef, searchRef, rerenderSame: () => utils.rerender(buildTree()) };
}

describe('RacesPage URL->state hydration effect (#1026, #1235)', () => {
    it('re-derives filters from a changed searchParams without remounting the component', async () => {
        mockEvents.current = [runningEvent, trailEvent];
        const { navigateRef } = renderRacesPage('/events?activity=Running');

        // Initial URL filters to activityType=Running: only the Running event shows. Plain
        // getByText/queryByText assertions (no @testing-library/jest-dom in this repo, see
        // TrailMapView.test.tsx's equivalent className/toContain checks) — getByText already
        // throws if the node is missing, and queryByText returns null when absent.
        expect(screen.getByText('Midnight Sun Run')).not.toBeNull();
        expect(screen.queryByText('Laugavegur Ultra')).toBeNull();

        // Same-route navigate() — React Router doesn't remount RacesPage for this, it just hands
        // it a new `searchParams`. This is exactly what SpotlightSearch / the nav menu do (#1026).
        act(() => { navigateRef.current!('/events?activity=TrailRunning'); });

        await waitFor(() => {
            expect(screen.getByText('Laugavegur Ultra')).not.toBeNull();
            expect(screen.queryByText('Midnight Sun Run')).toBeNull();
        });
    });
});

describe('RacesPage URL<->state sync effects settle without ping-ponging (#1026, #1235)', () => {
    it('normalizes a stale empty "q" param exactly once, then calls setSearchParams no further times', async () => {
        mockEvents.current = [runningEvent, trailEvent];
        setSearchParamsSpy.mockClear();

        // An empty "q=" is semantically "no search" (search state ends up '' either way) but isn't
        // the sync effect's own canonical serialization of that state (which omits the key
        // entirely) — so mounting here forces exactly one state->URL write to drop it, then the
        // URL->state effect above must read that cleaned-up URL back into equal-by-value state and
        // bail out via eventFiltersEqual, rather than writing the URL again (the #1026 ping-pong
        // this issue is about).
        renderRacesPage('/events?q=&activity=Running');

        await waitFor(() => expect(setSearchParamsSpy).toHaveBeenCalledTimes(1));

        const callsAfterSettling = setSearchParamsSpy.mock.calls.length;
        // Flush any further pending effects/microtasks — a looping pair of effects would keep
        // calling setSearchParams here instead of staying at 1.
        await act(async () => { await Promise.resolve(); });

        expect(setSearchParamsSpy).toHaveBeenCalledTimes(callsAfterSettling);
        expect(setSearchParamsSpy).toHaveBeenCalledTimes(1);
    });

    it('does not call setSearchParams on mount when the URL is already in canonical form', async () => {
        mockEvents.current = [runningEvent, trailEvent];
        setSearchParamsSpy.mockClear();

        renderRacesPage('/events?activity=Running');

        expect(screen.getByText('Midnight Sun Run')).not.toBeNull();
        await act(async () => { await Promise.resolve(); });

        expect(setSearchParamsSpy).not.toHaveBeenCalled();
    });
});

// #2017 round 3: a shared link with a `locations` param, loaded with a cold useLocationTree
// cache, used to lose that param permanently. The hydration effect and the write effect both fire
// on the same commit when `loading` flips true→false; the write effect's closure, in that exact
// commit, still read the *previous* render's selectedLocationItems ([] while loading) because
// setSelectedLocationItems only takes effect on the *next* render — so it wrote `locations: null`,
// wiping the very param hydration was restoring in the same breath. The fix guards the write
// effect on `locationHydrated` state (set in the same batched update as setSelectedLocationItems),
// not `!locationTreeLoading` directly — this test exercises the exact true→false transition that
// regression needs to reproduce, which the file's otherwise-constant `loading: false` mock never did.
describe('RacesPage location filter survives the tree-loading transition (#2017 round 3)', () => {
    it('does not wipe a pre-existing `locations` URL param while the tree is still loading, then keeps it once the tree resolves', async () => {
        mockEvents.current = [];
        // Cold cache: the tree fetch is still pending at mount — locationMenuItems is empty, so the
        // hydration effect cannot yet match 'akureyri' against anything real.
        mockLocationTree.current = { tree: [], loading: true };

        const { searchRef, rerenderSame } = renderRacesPage('/events?locations=akureyri');

        // While the tree is still loading, the write effect must leave `locations` alone —
        // selectedLocationItems is [] at this point, and round 2's bug was writing that straight
        // through as `locations: null`.
        await act(async () => { await Promise.resolve(); });
        expect(searchRef.current).toContain('locations=akureyri');

        // The tree fetch resolves with real data that matches the URL's slug.
        const akureyriNode: LocationTreeNode = {
            id: 'loc-akureyri', name: 'Akureyri', nameEn: null, slug: 'akureyri', type: 'Town',
            trailsCount: 0, totalTrailsCount: 0, children: [],
        };
        act(() => { mockLocationTree.current = { tree: [akureyriNode], loading: false }; });
        // Re-invokes every hook in the tree (including the now-updated useLocationTree() mock)
        // against the unchanged URL — mirrors the real loading:true→false transition react-query
        // would deliver via a state update inside the query, just driven manually here.
        act(() => { rerenderSame(); });

        // The param must still be there, restored (not wiped) — this is the acceptance criterion
        // round 2's fix broke: a shared link with a location filter must survive a fresh load.
        await waitFor(() => expect(searchRef.current).toContain('locations=akureyri'));
    });
});

// #2019: the Location filter used to be gated on `locationMenuItems.length > 0`, so it was absent
// from the DOM entirely (not just disabled) until the tree resolved — opening the advanced-filters
// panel on a cold cache showed no Location control at all. The fix renders the control's slot
// unconditionally: a disabled TextField shell while `locationTreeLoading` is true, swapped for the
// real interactive Autocomplete once it resolves.
describe('RacesPage location filter renders a disabled placeholder while the tree loads (#2019)', () => {
    it('shows a disabled Location field (not an absent one) before the tree resolves, then an enabled Autocomplete after', async () => {
        mockEvents.current = [];
        mockLocationTree.current = { tree: [], loading: true };

        const { rerenderSame } = renderRacesPage('/events');

        // Open the advanced-filters panel — the Location control only renders inside it.
        fireEvent.click(screen.getByText('filters').closest('button')!);

        // Present and disabled, not absent — this is the regression: querying for the field must
        // find something, and that something must be non-interactive while the tree is cold.
        const loadingField = await screen.findByLabelText('Location') as HTMLInputElement;
        expect(loadingField.disabled).toBe(true);
        // The disabled placeholder is a plain TextField, not the Autocomplete — no
        // MuiAutocomplete-rooted control yet, so a user can't open a dropdown that has nothing
        // loaded into it. (The page's sort Select also renders a role="combobox" node elsewhere,
        // so asserting on that role directly would be a false negative here.)
        expect(document.querySelector('.MuiAutocomplete-root')).toBeNull();

        // Tree resolves with real data.
        const akureyriNode: LocationTreeNode = {
            id: 'loc-akureyri', name: 'Akureyri', nameEn: null, slug: 'akureyri', type: 'Town',
            trailsCount: 0, totalTrailsCount: 0, children: [],
        };
        act(() => { mockLocationTree.current = { tree: [akureyriNode], loading: false }; });
        act(() => { rerenderSame(); });

        await waitFor(() => {
            const resolvedField = screen.getByLabelText('Location') as HTMLInputElement;
            expect(resolvedField.disabled).toBe(false);
        });
        // Now the real Autocomplete is in place.
        expect(document.querySelector('.MuiAutocomplete-root')).not.toBeNull();
    });
});

// #1514: the `months` URL param used to serialize filters.months' internal 0-indexed
// (Date.getMonth()) values verbatim, so a shareable URL read e.g. `months=11` for December —
// leaking a JS convention into a human-facing URL. The fix converts only at the URL boundary
// (RacesPage.tsx's parse/serialize effects); pill selection and eventHasMonthInSet stay 0-indexed.
describe('RacesPage months URL param is 1-indexed (#1514)', () => {
    const decEvent = makeEvent({
        id: 'event-dec', slug: 'december-run', name: 'December Run',
        daysUntil: 40, displayDate: '2026-12-20', nextEditionDate: '2026-12-20',
    });
    const janEvent = makeEvent({
        id: 'event-jan', slug: 'january-run', name: 'January Run',
        daysUntil: 70, displayDate: '2026-01-10', nextEditionDate: '2026-01-10',
    });

    it('selects the December pill and filters to December events for ?months=12', async () => {
        mockEvents.current = [decEvent, janEvent];
        renderRacesPage('/events?months=12');

        await waitFor(() => {
            expect(screen.getByText('December Run')).not.toBeNull();
            expect(screen.queryByText('January Run')).toBeNull();
        });

        // "Dec" renders in two places (the always-mounted filter-drawer month list and the
        // quick-filter pills row) — both are driven by the same filters.months value, so every
        // match must agree on the selected (filled) state.
        const decChips = screen.getAllByText('Dec').map(el => el.closest('.MuiChip-root'));
        expect(decChips.length).toBeGreaterThan(0);
        for (const chip of decChips) {
            expect(chip).not.toBeNull();
            expect(chip!.className).toContain('MuiChip-filled');
        }
    });

    it('selects the January pill (low end unaffected) for ?months=1', async () => {
        mockEvents.current = [decEvent, janEvent];
        renderRacesPage('/events?months=1');

        await waitFor(() => {
            expect(screen.getByText('January Run')).not.toBeNull();
            expect(screen.queryByText('December Run')).toBeNull();
        });

        const janChips = screen.getAllByText('Jan').map(el => el.closest('.MuiChip-root'));
        expect(janChips.length).toBeGreaterThan(0);
        for (const chip of janChips) {
            expect(chip).not.toBeNull();
            expect(chip!.className).toContain('MuiChip-filled');
        }
    });

    it('writes months=12 to the URL, not the internal 0-indexed 11, when December is selected', async () => {
        mockEvents.current = [decEvent, janEvent];
        setSearchParamsSpy.mockClear();
        renderRacesPage('/events?months=12');

        // The parse effect reads months=12 into internal index 11; the serialize effect must then
        // write 12 back out, not the internal 11 — this is the canonical-URL round-trip the issue
        // is about, and a regression here would be a sync effect that re-writes `months=11`.
        await act(async () => { await Promise.resolve(); });
        const monthsWrites = setSearchParamsSpy.mock.calls
            .map(([params]) => (params as URLSearchParams).get('months'))
            .filter((v): v is string => v !== null);
        for (const v of monthsWrites) {
            expect(v).toBe('12');
        }
    });
});

// #1951: the `tags` URL param drives EventFilters.selectedTags (AND-logic predicate in
// eventFilters.ts, unit-tested there) — this covers the URL round-trip and the
// activeFilterCount/summary update specifically, mirroring the months block above.
describe('RacesPage tag filter (#1951)', () => {
    const taggedEvent = makeEvent({
        id: 'event-tagged', slug: 'tagged-run', name: 'Tagged Run',
        daysUntil: 15, displayDate: '2026-12-10', nextEditionDate: '2026-12-10',
        tags: [{ name: 'Fjallahlaup', nameEn: 'Mountain run', slug: 'fjallahlaup', color: null }],
    });
    const untaggedEvent = makeEvent({
        id: 'event-untagged', slug: 'untagged-run', name: 'Untagged Run',
        daysUntil: 15, displayDate: '2026-12-10', nextEditionDate: '2026-12-10',
    });

    it('filters to only the event carrying the selected tag for ?tags=fjallahlaup', async () => {
        mockEvents.current = [taggedEvent, untaggedEvent];
        renderRacesPage('/events?tags=fjallahlaup');

        await waitFor(() => {
            expect(screen.getByText('Tagged Run')).not.toBeNull();
            expect(screen.queryByText('Untagged Run')).toBeNull();
        });
    });

    it('does not throw and shows no tag UI when no loaded event carries any tags (pre-backfill data state)', async () => {
        mockEvents.current = [untaggedEvent];
        renderRacesPage('/events?tags=fjallahlaup');

        // The selected tag doesn't exist among the loaded events' own tags, so every event is
        // filtered out — same AND-logic outcome as a real but absent tag, and the page must not
        // throw while rendering the (empty) availableTags list.
        await waitFor(() => {
            expect(screen.queryByText('Untagged Run')).toBeNull();
        });
    });

    it('round-trips tags=fjallahlaup back to the URL unchanged once settled', async () => {
        mockEvents.current = [taggedEvent, untaggedEvent];
        setSearchParamsSpy.mockClear();
        renderRacesPage('/events?tags=fjallahlaup');

        await act(async () => { await Promise.resolve(); });
        const tagsWrites = setSearchParamsSpy.mock.calls
            .map(([params]) => (params as URLSearchParams).get('tags'))
            .filter((v): v is string => v !== null);
        for (const v of tagsWrites) {
            expect(v).toBe('fjallahlaup');
        }
    });

    it('counts the selected tag in the active-filter count button', async () => {
        mockEvents.current = [taggedEvent, untaggedEvent];
        renderRacesPage('/events?tags=fjallahlaup');

        await waitFor(() => {
            expect(screen.getByText('1 filter active')).not.toBeNull();
        });
    });

    // #1998: availableTags used to be derived from the raw, unfiltered `events` array, so a tag
    // carried only by a Hidden/Unlisted event still rendered as a clickable chip — selecting it
    // then filtered the visible list to zero results with no indication why, since the chip's own
    // event never shows up in that list. The fix sources availableTags from the same
    // Hidden/Unlisted-excluding `visible` array as filterOptions/pillMeta/filtered.
    it('does not render a filter chip for a tag that exists only on a Hidden event', async () => {
        const hiddenTaggedEvent = makeEvent({
            id: 'event-hidden-tagged', slug: 'hidden-tagged-run', name: 'Hidden Tagged Run',
            status: 'Hidden', daysUntil: 15, displayDate: '2026-12-10', nextEditionDate: '2026-12-10',
            tags: [{ name: 'Leyniflokkur', nameEn: 'Secret tag', slug: 'leyniflokkur', color: null }],
        });
        mockEvents.current = [hiddenTaggedEvent, untaggedEvent];
        renderRacesPage('/events');

        await waitFor(() => {
            expect(screen.getByText('Untagged Run')).not.toBeNull();
        });
        // The event carrying the tag is Hidden and correctly never renders; the regression this
        // guards against is the tag's own chip rendering anyway, so check the chip label itself
        // rather than relying on the (expected either way) absence of the event's name.
        expect(screen.queryByText('Secret tag')).toBeNull();
        expect(screen.queryByText('Leyniflokkur')).toBeNull();
    });
});

// #2016: event tags as chips on the list-view card itself (not just the #1951 filter dropdown
// above) — filled+tag.color when set, outlined otherwise (mirrors TrailCard.tsx:431-450), gated
// by tagsEnabled, and clicking one toggles filters.selectedTags in place rather than navigating to
// the event's own details page.
describe('RacesPage event-card tag chips (#2016)', () => {
    const tagMountain = { name: 'Fjallahlaup', nameEn: 'Mountain run', slug: 'fjallahlaup', color: null };
    const tagCity = { name: 'Borgarhlaup', nameEn: 'City run', slug: 'borgarhlaup', color: '#ff0000' };
    const eventA = makeEvent({
        id: 'event-a', slug: 'event-a', name: 'Event A',
        daysUntil: 15, displayDate: '2026-12-10', nextEditionDate: '2026-12-10',
        tags: [tagMountain],
    });
    const eventB = makeEvent({
        id: 'event-b', slug: 'event-b', name: 'Event B',
        daysUntil: 16, displayDate: '2026-12-11', nextEditionDate: '2026-12-11',
        tags: [tagCity],
    });

    it('renders a tag chip on the event card itself, filled when tag.color is set and outlined when it is not', async () => {
        mockEvents.current = [eventA, eventB];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event A')).not.toBeNull());
        const cardA = screen.getByText('Event A').closest('.MuiCard-root') as HTMLElement;
        const cardB = screen.getByText('Event B').closest('.MuiCard-root') as HTMLElement;

        const outlinedChip = within(cardA).getByText('Mountain run').closest('.MuiChip-root');
        expect(outlinedChip?.className).toContain('MuiChip-outlined');

        const filledChip = within(cardB).getByText('City run').closest('.MuiChip-root');
        expect(filledChip?.className).toContain('MuiChip-filled');
    });

    it('does not render a tag chip on a card for an event with no tags', async () => {
        const untagged = makeEvent({
            id: 'event-untagged-card', slug: 'event-untagged-card', name: 'No Tags Event',
            daysUntil: 17, displayDate: '2026-12-12', nextEditionDate: '2026-12-12',
        });
        mockEvents.current = [untagged];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('No Tags Event')).not.toBeNull());
        expect(screen.queryByText('Mountain run')).toBeNull();
        expect(screen.queryByText('City run')).toBeNull();
    });

    it('clicking a card tag chip narrows the list in place, without navigating to the event', async () => {
        mockEvents.current = [eventA, eventB];
        const { pathnameRef } = renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event A')).not.toBeNull());
        const cardA = screen.getByText('Event A').closest('.MuiCard-root') as HTMLElement;
        fireEvent.click(within(cardA).getByText('Mountain run'));

        await waitFor(() => {
            expect(screen.getByText('Event A')).not.toBeNull();
            expect(screen.queryByText('Event B')).toBeNull();
        });
        // The chip click must have stopped propagation/prevented the card's own RouterLink
        // navigation — the route stays '/events', never '/events/event-a'.
        expect(pathnameRef.current).toBe('/events');
    });

    it('renders no tag chips on the card itself when tags_page is disabled', async () => {
        mockFlagsEnabled.current = false;
        mockEvents.current = [eventA, eventB];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event A')).not.toBeNull());
        // Scoped to the card, not the whole screen — the pre-existing #1951 filter-dropdown chip
        // (out of scope here, see the describe block above) stays ungated by tagsEnabled by
        // design, so it still renders 'Mountain run' elsewhere in the DOM even with tags_page off.
        const cardA = screen.getByText('Event A').closest('.MuiCard-root') as HTMLElement;
        const cardB = screen.getByText('Event B').closest('.MuiCard-root') as HTMLElement;
        expect(within(cardA).queryByText('Mountain run')).toBeNull();
        expect(within(cardB).queryByText('City run')).toBeNull();
    });
});

// #1989: "Open for registration" advanced-filter checkbox — mirrors the tag filter's test
// shape above (URL hydration, round-trip, active-filter count) and adds a checkbox-click
// round-trip, since this filter is reached via a literal checkbox rather than a chip/pill.
describe('RacesPage open-for-registration filter (#1989)', () => {
    const openEvent = makeEvent({
        id: 'event-open', slug: 'open-run', name: 'Open Registration Run',
        daysUntil: 15, displayDate: '2026-12-10', nextEditionDate: '2026-12-10',
        registrationUrl: 'https://example.com/register', registrationStatus: 'Open',
        distances: [{ label: '10 km', ticketStatus: 'Available' }],
    });
    const closedEvent = makeEvent({
        id: 'event-closed', slug: 'closed-run', name: 'Closed Registration Run',
        daysUntil: 15, displayDate: '2026-12-10', nextEditionDate: '2026-12-10',
        registrationUrl: null, registrationStatus: null,
    });

    it('filters to only the event open for registration for ?openReg=true', async () => {
        mockEvents.current = [openEvent, closedEvent];
        renderRacesPage('/events?openReg=true');

        await waitFor(() => {
            expect(screen.getByText('Open Registration Run')).not.toBeNull();
            expect(screen.queryByText('Closed Registration Run')).toBeNull();
        });
    });

    it('round-trips openReg=true back to the URL unchanged once settled', async () => {
        mockEvents.current = [openEvent, closedEvent];
        setSearchParamsSpy.mockClear();
        renderRacesPage('/events?openReg=true');

        await act(async () => { await Promise.resolve(); });
        const writes = setSearchParamsSpy.mock.calls
            .map(([params]) => (params as URLSearchParams).get('openReg'))
            .filter((v): v is string => v !== null);
        for (const v of writes) {
            expect(v).toBe('true');
        }
    });

    it('counts the filter in the active-filter count button', async () => {
        mockEvents.current = [openEvent, closedEvent];
        renderRacesPage('/events?openReg=true');

        await waitFor(() => {
            expect(screen.getByText('1 filter active')).not.toBeNull();
        });
    });

    it('pre-checks the checkbox when loaded from ?openReg=true, and unchecking it clears the URL param', async () => {
        mockEvents.current = [openEvent, closedEvent];
        renderRacesPage('/events?openReg=true');

        const checkbox = await screen.findByLabelText('Open for registration') as HTMLInputElement;
        expect(checkbox.checked).toBe(true);

        setSearchParamsSpy.mockClear();
        fireEvent.click(checkbox);

        await waitFor(() => {
            const lastCall = setSearchParamsSpy.mock.calls.at(-1);
            const params = lastCall?.[0] as URLSearchParams;
            expect(params.get('openReg')).toBeNull();
        });
        await waitFor(() => {
            expect(screen.getByText('Open Registration Run')).not.toBeNull();
            expect(screen.getByText('Closed Registration Run')).not.toBeNull();
        });
    });
});

// #1489: navigator.clipboard.writeText(...) is a Promise-returning API; the Copy URL and Copy
// list buttons used to flip to the "copied" checkmark unconditionally, right after firing the
// call, so a rejected promise (permission denied, insecure context, etc.) still showed a success
// checkmark for a copy that never happened. These stub writeText to reject and assert the
// checkmark (CheckIcon, data-testid from @mui/icons-material's createSvgIcon) never appears, while
// the pre-copy icon (ContentCopyIcon / FormatListBulletedIcon) stays put.
describe('RacesPage copy buttons do not show success on a rejected clipboard write (#1489)', () => {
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

    it('Copy URL button keeps the pre-copy icon when writeText rejects', async () => {
        stubRejectingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        // activity=Running makes activeFilterCount > 0, which is what gates the Copy URL button.
        renderRacesPage('/events?activity=Running');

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
        mockEvents.current = [runningEvent, trailEvent];
        renderRacesPage('/events?activity=Running');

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

    // #1498: same silent-failure pattern as the two call sites above, found in the Site QR
    // dialog's "Copy site URL" button. That button is only reachable once the dialog is open, so
    // this opens it via the unconditional Site QR Fab (aria-label t('races.shareQR')) first.
    it('Site QR dialog copy button keeps the pre-copy icon when writeText rejects', async () => {
        stubRejectingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        renderRacesPage('/events?activity=Running');

        const shareQRIcon = screen.getByTestId('QrCode2Icon');
        const shareQRFab = shareQRIcon.closest('button');
        expect(shareQRFab).not.toBeNull();
        fireEvent.click(shareQRFab!);

        // activity=Running also renders the page's own "Copy filter URL" button sharing the same
        // ContentCopyIcon testid, so the copy button under test must be scoped to the dialog.
        const dialog = screen.getByRole('dialog');
        const copyIcon = within(dialog).getByTestId('ContentCopyIcon');
        const copyButton = copyIcon.closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            await Promise.resolve().catch(() => {});
        });

        expect(within(dialog).queryByTestId('CheckIcon')).toBeNull();
        expect(within(dialog).getByTestId('ContentCopyIcon')).not.toBeNull();
    });
});

// #1512: the reject-path tests above only prove the buttons don't show a false positive — they
// don't prove the success state ever renders at all. These cover the resolve path (mirroring
// TrailList.test.tsx's #1497 "copy buttons show the copied checkmark when writeText resolves"
// block) so a regression that broke the "copied" checkmark entirely, not just the reject-path
// bug, would also be caught.
describe('RacesPage copy buttons show the copied checkmark when writeText resolves (#1512)', () => {
    // #1521: each handler below arms a real 2000ms setTimeout (RacesPage.tsx:710-715/:732-742/
    // :1909-1913) to reset the checkmark back to the copy icon, and that setTimeout is still live
    // when the test returns if nothing advances it. Fake timers here, advanced well past 2000ms
    // and torn down in afterEach, so nothing outlives the test.
    //
    // This also happens to settle RacesPage.tsx:268-280's one-time swipe-hint timer (1200ms, then
    // a nested 800ms) — reachable in principle on every renderRacesPage() call in this file, but
    // under *real* timers (every other describe block above) the component unmounts via the
    // top-level afterEach(cleanup) well before 1200ms of real wall-clock time passes, and the
    // effect's own `return () => clearTimeout(timer)` cancels it — so it was never actually
    // left pending in those blocks. Here, advancing fake time by more than 2000ms does fire it for
    // real; advancing comfortably past both its 1200ms and nested 800ms (i.e. past the 2000ms
    // mark) rather than stopping exactly at 2000ms keeps that settle deterministic too.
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

    it('Copy URL button swaps to CheckIcon when writeText resolves', async () => {
        stubResolvingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        renderRacesPage('/events?activity=Running');

        const copyIcon = screen.getByTestId('ContentCopyIcon');
        const copyButton = copyIcon.closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            // Flush the resolved microtask through the .then() handler.
            await Promise.resolve();
        });

        expect(screen.getByTestId('CheckIcon')).not.toBeNull();
        expect(screen.queryByTestId('ContentCopyIcon')).toBeNull();

        // Run the 2000ms reset timer (RacesPage.tsx:710-715) to completion inside act() — the
        // callback updates React state — plus the swipe-hint timer chain past its own 2000ms
        // total, so neither is left pending once the test returns.
        await act(async () => {
            vi.advanceTimersByTime(2100);
        });
    });

    it('Copy list button swaps to CheckIcon when writeText resolves', async () => {
        stubResolvingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        renderRacesPage('/events?activity=Running');

        const listIcon = screen.getByTestId('FormatListBulletedIcon');
        const listButton = listIcon.closest('button');
        expect(listButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(listButton!);
            await Promise.resolve();
        });

        expect(screen.getByTestId('CheckIcon')).not.toBeNull();
        expect(screen.queryByTestId('FormatListBulletedIcon')).toBeNull();

        // Run the 2000ms reset timer (RacesPage.tsx:732-742) to completion inside act() — same
        // reasoning as the Copy URL test above.
        await act(async () => {
            vi.advanceTimersByTime(2100);
        });
    });

    // #1498/#1512: same resolve-path parity for the Site QR dialog's copy button as the two
    // call sites above — opened via the Site QR Fab (aria-label t('races.shareQR')) first.
    it('Site QR dialog copy button swaps to CheckIcon when writeText resolves', async () => {
        stubResolvingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        renderRacesPage('/events?activity=Running');

        const shareQRIcon = screen.getByTestId('QrCode2Icon');
        const shareQRFab = shareQRIcon.closest('button');
        expect(shareQRFab).not.toBeNull();
        fireEvent.click(shareQRFab!);

        // activity=Running also renders the page's own "Copy filter URL" button sharing the same
        // ContentCopyIcon testid, so the copy button under test must be scoped to the dialog.
        const dialog = screen.getByRole('dialog');
        const copyIcon = within(dialog).getByTestId('ContentCopyIcon');
        const copyButton = copyIcon.closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            await Promise.resolve();
        });

        expect(within(dialog).getByTestId('CheckIcon')).not.toBeNull();
        expect(within(dialog).queryByTestId('ContentCopyIcon')).toBeNull();

        // Run the dialog's own 2000ms reset timer (RacesPage.tsx:1909-1913) to completion inside
        // act() — same reasoning as the two tests above.
        await act(async () => {
            vi.advanceTimersByTime(2100);
        });
    });
});

// #1524: linkCopiedTimer/listCopiedTimer (RacesPage.tsx:197/199) and the Site QR dialog's own
// siteQRCopiedTimer each arm a real 2000ms setTimeout on a successful copy but were never cleared
// on unmount — so unmounting within that window left the timer live, and its callback's
// setXCopied(false) then fired a React "state update on an unmounted component" warning (surfaced
// via console.error). Fake timers so the still-pending callback can be advanced past 2000ms
// *after* unmount, inside the same act() call, without waiting on real wall-clock time.
describe('RacesPage copy buttons do not leak timer state updates after unmount (#1524)', () => {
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

    it('Copy URL button: unmounting right after a successful copy logs no console error/warn', async () => {
        stubResolvingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        const { unmount } = renderRacesPage('/events?activity=Running');

        const copyButton = screen.getByTestId('ContentCopyIcon').closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            await Promise.resolve();
        });

        unmount();

        // The pre-#1524 bug only surfaces once the orphaned 2000ms timer actually fires.
        await act(async () => {
            vi.advanceTimersByTime(2100);
        });

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(consoleWarnSpy).not.toHaveBeenCalled();
    });

    it('Copy list button: unmounting right after a successful copy logs no console error/warn', async () => {
        stubResolvingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        const { unmount } = renderRacesPage('/events?activity=Running');

        const listButton = screen.getByTestId('FormatListBulletedIcon').closest('button');
        expect(listButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(listButton!);
            await Promise.resolve();
        });

        unmount();

        await act(async () => {
            vi.advanceTimersByTime(2100);
        });

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(consoleWarnSpy).not.toHaveBeenCalled();
    });

    // #1524: the Site QR dialog copy button had no timer ref at all before this fix, so it's the
    // most direct regression guard for the acceptance criterion that it's now stored in a ref and
    // cleared on unmount — opened via the Site QR Fab (aria-label t('races.shareQR')) first, same
    // as the resolve/reject-path tests above.
    it('Site QR dialog copy button: unmounting right after a successful copy logs no console error/warn', async () => {
        stubResolvingClipboard();
        mockEvents.current = [runningEvent, trailEvent];
        const { unmount } = renderRacesPage('/events?activity=Running');

        const shareQRIcon = screen.getByTestId('QrCode2Icon');
        const shareQRFab = shareQRIcon.closest('button');
        expect(shareQRFab).not.toBeNull();
        fireEvent.click(shareQRFab!);

        const dialog = screen.getByRole('dialog');
        const copyIcon = within(dialog).getByTestId('ContentCopyIcon');
        const copyButton = copyIcon.closest('button');
        expect(copyButton).not.toBeNull();

        await act(async () => {
            fireEvent.click(copyButton!);
            await Promise.resolve();
        });

        unmount();

        await act(async () => {
            vi.advanceTimersByTime(2100);
        });

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        expect(consoleWarnSpy).not.toHaveBeenCalled();
    });
});

// #1601: list view's Register button (RacesPage.tsx:1597's swipe leftActions and :1743's inline
// card button, both gated on the same comp.distances) used to ignore #1553's per-race 'NotStarted'
// ticketStatus — an edition whose races hadn't opened registration yet still showed a live button.
// The swipe leftActions copy of the button only renders once the card is swipe-revealed (not on a
// plain mount — see SwipeableCard's showLeftPanel), so these assert against the always-rendered
// inline button; both call sites share the same isAllUnavailableForRegistration(comp.distances)
// condition, so this is a regression guard for both.
describe('RacesPage list view Register button respects per-race NotStarted ticketStatus (#1601)', () => {
    function makeRegisterableEvent(overrides: Partial<EventSummary> = {}): EventSummary {
        return makeEvent({
            registrationUrl: 'https://example.com/register',
            registrationStatus: 'Open',
            daysUntil: 10,
            ...overrides,
        });
    }

    it('hides the Register button when every race is NotStarted and registration is Open', async () => {
        mockEvents.current = [makeRegisterableEvent({
            distances: [{ label: '10 km', ticketStatus: 'NotStarted' }, { label: '21 km', ticketStatus: 'NotStarted' }],
        })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.queryByText('Register')).toBeNull();
    });

    it('hides the Register button for a mix of SoldOut/NotStarted with zero Available/AlmostSoldOut races', async () => {
        mockEvents.current = [makeRegisterableEvent({
            distances: [{ label: '10 km', ticketStatus: 'SoldOut' }, { label: '21 km', ticketStatus: 'NotStarted' }],
        })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.queryByText('Register')).toBeNull();
    });

    it('still shows the Register button when at least one race is Available (regression guard)', async () => {
        mockEvents.current = [makeRegisterableEvent({
            distances: [{ label: '10 km', ticketStatus: 'NotStarted' }, { label: '21 km', ticketStatus: 'Available' }],
        })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Register')).not.toBeNull());
    });

    it('shows the Register button when distances is empty, unchanged from before #1601', async () => {
        mockEvents.current = [makeRegisterableEvent({ distances: [] })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Register')).not.toBeNull());
    });
});

// #1926: a NotStarted-status event hid the Register button (via #1601's isAllUnavailableForRegistration
// gate) with nothing to explain why — the visitor just saw no registration UI at all. Only the
// visible card chip (RacesPage.tsx's non-swipe branch) is exercised here: SwipeableCard
// (components/SwipeableCard.tsx:126) doesn't mount leftActions into the DOM at all until the card
// is actually swiped, so the hidden swipe-reveal counterpart never shows up in these queries.
describe('RacesPage list view shows a "Registration opens" chip for NotStarted status (#1926)', () => {
    function makeNotStartedEvent(overrides: Partial<EventSummary> = {}): EventSummary {
        return makeEvent({
            registrationUrl: 'https://example.com/register',
            registrationStatus: 'NotStarted',
            registrationOpens: '2026-12-10T00:00:00Z',
            daysUntil: 10,
            distances: [{ label: '10 km', ticketStatus: 'NotStarted' }],
            ...overrides,
        });
    }

    it('shows the chip when registrationStatus is NotStarted and registrationOpens is set', async () => {
        mockEvents.current = [makeNotStartedEvent()];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.getByText(/Registration opens/)).not.toBeNull();
        expect(screen.queryByText('Register')).toBeNull();
    });

    it('renders nothing when registrationStatus is NotStarted but registrationOpens is null (regression guard)', async () => {
        mockEvents.current = [makeNotStartedEvent({ registrationOpens: null })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
        expect(screen.queryByText('Register')).toBeNull();
    });

    it('does not show the chip for Open status, unchanged from before #1926', async () => {
        mockEvents.current = [makeNotStartedEvent({
            registrationStatus: 'Open',
            distances: [{ label: '10 km', ticketStatus: null }],
        })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Register')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    it('does not show the chip for Closed status, unchanged from before #1926', async () => {
        mockEvents.current = [makeNotStartedEvent({
            registrationStatus: 'Closed',
            distances: [{ label: '10 km', ticketStatus: 'Closed' }],
        })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    it('does not show the chip for NotRequired status, unchanged from before #1926', async () => {
        mockEvents.current = [makeNotStartedEvent({ registrationStatus: 'NotRequired' })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    it('does not show the chip for Invitational status, unchanged from before #1926', async () => {
        mockEvents.current = [makeNotStartedEvent({ registrationStatus: 'Invitational' })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    // Review round 4 (PR #1936): back to gating the chip on isAllUnavailableForRegistration(distances)
    // (round 2's approach) — round 3's unconditional top branch broke a Series race whose own
    // per-race RegistrationOpensMinutesBeforeRace window had already opened while the edition-level
    // registrationStatus was still NotStarted (EditionStatusHelpers.cs:103-126): that race's
    // distances entry reads as available, so isAllUnavailableForRegistration is false and distances
    // null/empty — never having had a chance to read as "all unavailable" — must fall through to the
    // Register-button branch exactly as #1601 intended, not show the opens-chip.
    it('shows the Register button, not the chip, when NotStarted and distances is null', async () => {
        mockEvents.current = [makeNotStartedEvent({ distances: null })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Register')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    it('shows the Register button, not the chip, when NotStarted and distances is empty', async () => {
        mockEvents.current = [makeNotStartedEvent({ distances: [] })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Register')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    // Review round 3 (PR #1936): an org can set a NotStarted edition's opening date before it has
    // published the registration link itself — the chip previously lived behind
    // `registrationUrl && ...`, so a null registrationUrl hid it even though registrationOpens was
    // known. The chip must render independently of registrationUrl, as long as distances still
    // reads as all-unavailable (the default fixture here: a single NotStarted distance).
    it('shows the chip even when registrationUrl is not yet set (Bug 2 regression guard)', async () => {
        mockEvents.current = [makeNotStartedEvent({ registrationUrl: null })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText(/Registration opens/)).not.toBeNull());
        expect(screen.queryByText('Register')).toBeNull();
    });

    // Review round 4 (PR #1936): the Series-race scenario that round 3's unconditional chip broke —
    // the edition-level registrationStatus is still NotStarted (with registrationOpens set), but
    // this particular race's own distance entry is Available (its per-race registration window has
    // already opened per RegistrationOpensMinutesBeforeRace). isAllUnavailableForRegistration must
    // read false here, so the chip must stay out of the way and the Register button must render.
    it('shows the Register button, not the chip, for a Series race whose own distance is Available despite edition-level NotStarted', async () => {
        mockEvents.current = [makeNotStartedEvent({
            distances: [
                { label: '10 km', ticketStatus: 'NotStarted' },
                { label: '21 km', ticketStatus: 'Available' },
            ],
        })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Register')).not.toBeNull());
        expect(screen.queryByText(/Registration opens/)).toBeNull();
    });

    // #1937: the block above only ever exercised the always-visible card chip. SwipeableCard
    // (components/SwipeableCard.tsx:126-153) doesn't mount leftActions into the DOM until the card
    // is actually swiped past LEFT_THRESHOLD (60px) — this drives that swipe via the
    // `swipeable-card-surface` test id (SwipeableCard.test.tsx covers SwipeableCard's own mount
    // mechanics in isolation) and asserts the same "Registration opens" chip (RacesPage.tsx:1618)
    // renders inside the revealed leftActions slot, not just the card's own always-visible copy.
    it('shows the "Registration opens" chip inside the swipe-reveal leftActions slot', async () => {
        mockEvents.current = [makeNotStartedEvent()];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Event')).not.toBeNull());

        // Before swiping, only the always-visible card chip (RacesPage.tsx:1770) has rendered —
        // the leftActions copy (RacesPage.tsx:1635) isn't in the DOM yet because SwipeableCard
        // hasn't mounted it.
        expect(screen.getAllByText(/Registration opens/)).toHaveLength(1);

        const surfaces = screen.getAllByTestId('swipeable-card-surface');
        expect(surfaces.length).toBeGreaterThan(0);
        const surface = surfaces[0];

        act(() => {
            fireEvent.touchStart(surface, { touches: [{ clientX: 200, clientY: 0 }] });
            // deltaX = 130 - 200 = -70, past the 60px LEFT_THRESHOLD.
            fireEvent.touchMove(surface, { touches: [{ clientX: 130, clientY: 0 }] });
            fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 130, clientY: 0 }] });
        });

        // After the swipe, both the always-visible chip and the newly-mounted leftActions chip
        // are present — the second match is the swipe-reveal slot this test targets.
        await waitFor(() => expect(screen.getAllByText(/Registration opens/)).toHaveLength(2));
        expect(screen.queryByText('Register')).toBeNull();
    });
});

// #1664: PR #1661's list-card redesign incidentally fixed a pre-existing regression where the
// series-race branch (RacesPage.tsx:1398, row.kind === 'series-race') rendered none of the
// Cancelled chip, Unconfirmed chip, or Announcement alert that the regular-event branch already
// had — #1652 is prior precedent for the two branches drifting like this. None of the describe
// blocks above exercise a seriesRaces row at all, so nothing guarded against the gap reopening.
// These build a Series event with one seriesRaces entry (flattenEventRows, eventUtils.ts:249,
// only emits a 'series-race' row when event.type === 'Series' and seriesRaces is non-empty) and
// assert each of the three pieces of UI directly off isEffectivelyCancelled/isEffectivelyUnconfirmed
// (eventUtils.ts:7-14), which read off the *event* (comp), not the race.
describe('RacesPage series-race row renders Cancelled/Unconfirmed/Announcement (#1664)', () => {
    function makeSeriesRaceEvent(overrides: Partial<EventSummary> = {}): EventSummary {
        return makeEvent({
            type: 'Series',
            seriesRaces: [{
                raceId: 'race-1',
                raceName: 'Series Race One',
                raceNameEn: null,
                dateOfRace: '2026-12-01',
                startTime: null,
                distanceLabel: '10 km',
                trailElevationGain: null,
                ticketStatus: 'Open',
                registrationUrl: null,
            }],
            ...overrides,
        });
    }

    it('renders the Cancelled chip for a series-race row whose parent event is effectively cancelled', async () => {
        mockEvents.current = [makeSeriesRaceEvent({ status: 'Cancelled' })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Series Race One')).not.toBeNull());
        expect(screen.getByText('Cancelled')).not.toBeNull();
        expect(screen.queryByText('Date is unconfirmed')).toBeNull();
    });

    it('renders the Unconfirmed/upcoming chip for a series-race row that is unconfirmed but not cancelled', async () => {
        mockEvents.current = [makeSeriesRaceEvent({ editionStatus: 'Unconfirmed' })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Series Race One')).not.toBeNull());
        expect(screen.getByText('Date is unconfirmed')).not.toBeNull();
        expect(screen.queryByText('Cancelled')).toBeNull();
    });

    it('renders the Announcement alert for a series-race row whose parent event has an alert message', async () => {
        mockEvents.current = [makeSeriesRaceEvent({ alertMessage: 'Route changed this year due to construction' })];
        renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Series Race One')).not.toBeNull());
        expect(screen.getByText('Route changed this year due to construction')).not.toBeNull();
    });
});

// #1925: CardActionArea previously navigated purely via an onClick handler, with no `href` —
// browsers have nothing to attach "open in new tab"/"copy link" to, and middle-click/ctrl-click
// silently did nothing. Converting to `component={RouterLink} to=...` renders a real `<a>`.
describe('RacesPage event cards render as real anchors, not div-only onClick (#1925)', () => {
    it('renders the default list-view event card as an <a href="/events/<slug>">', async () => {
        mockEvents.current = [runningEvent];
        const { container } = renderRacesPage('/events?activity=Running');

        await waitFor(() => expect(screen.getByText('Midnight Sun Run')).not.toBeNull());

        const link = container.querySelector('a[href="/events/midnight-sun-run"]');
        expect(link).not.toBeNull();
        expect(link!.tagName).toBe('A');
    });

    it('still navigates client-side on a plain left-click of the card', async () => {
        mockEvents.current = [runningEvent];
        const { container, pathnameRef } = renderRacesPage('/events?activity=Running');

        await waitFor(() => expect(screen.getByText('Midnight Sun Run')).not.toBeNull());
        expect(pathnameRef.current).toBe('/events');

        const link = container.querySelector('a[href="/events/midnight-sun-run"]') as HTMLAnchorElement;
        fireEvent.click(link);

        await waitFor(() => expect(pathnameRef.current).toBe('/events/midnight-sun-run'));
    });

    it('renders the "recently completed" (justRaced) card as a real anchor', async () => {
        const justRacedEvent = makeEvent({
            id: 'event-just-raced', slug: 'just-raced-run', name: 'Just Raced Run',
            daysUntil: -1, displayDate: '2026-11-20', nextEditionDate: '2026-11-20',
            recentlyCompletedSeriesRace: null,
        });
        mockEvents.current = [justRacedEvent];
        const { container } = renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Just Raced Run')).not.toBeNull());

        const link = container.querySelector('a[href="/events/just-raced-run"]');
        expect(link).not.toBeNull();
    });

    it('renders a series-race list-view card as a real anchor pointing at the parent event slug', async () => {
        const seriesEvent = makeEvent({
            id: 'event-series', slug: 'series-run', name: 'Series Run', type: 'Series',
            seriesRaces: [{
                raceId: 'race-1',
                raceName: 'Series Race One',
                raceNameEn: null,
                dateOfRace: '2026-12-01',
                startTime: null,
                distanceLabel: '10 km',
                trailElevationGain: null,
                ticketStatus: 'Open',
                registrationUrl: null,
            }],
        });
        mockEvents.current = [seriesEvent];
        const { container } = renderRacesPage('/events');

        await waitFor(() => expect(screen.getByText('Series Race One')).not.toBeNull());

        const link = container.querySelector('a[href="/events/series-run"]');
        expect(link).not.toBeNull();
    });
});

// #2020: PR #2017 (#2015) added handleLocationSelect, resetAllFilters, and the `locations`
// URL round-trip, but only the predicate layer they feed into (applyFilters' location branch) got
// unit coverage, in eventFilters.test.ts — see that file's "applyFilters — location filter" block,
// which this mirrors via a 3-level tree (region -> town -> village) to prove the expansion isn't
// just one level deep. None of these behaviors have a dedicated element to assert on directly
// (handleLocationSelect/resetAllFilters aren't exported, and filters.locations isn't rendered
// anywhere) — every test below observes them through their effect on the rendered event list and/or
// the `locations` URL param instead, same indirection RacesPage.test.tsx already uses throughout.
describe('RacesPage location filter: select/reset/URL round-trip (#2020)', () => {
    // village (leaf) -> town -> region: handleLocationSelect's descendantSlugs map is built
    // recursively (RacesPage.tsx's flatten()), so a 2-level-deep grandchild is the minimum tree
    // shape that can tell "every descendant" apart from "just the clicked item's direct children".
    const villageNode: LocationTreeNode = {
        id: 'loc-village', name: 'Siglufjordur', nameEn: null, slug: 'siglufjordur', type: 'Village',
        trailsCount: 0, totalTrailsCount: 0, children: [],
    };
    const townNode: LocationTreeNode = {
        id: 'loc-town', name: 'Akureyri', nameEn: null, slug: 'akureyri', type: 'Town',
        trailsCount: 0, totalTrailsCount: 0, children: [villageNode],
    };
    const regionNode: LocationTreeNode = {
        id: 'loc-region', name: 'North Region', nameEn: null, slug: 'north-region', type: 'Region',
        trailsCount: 0, totalTrailsCount: 0, children: [townNode],
    };

    const regionEvent = makeEvent({
        id: 'event-region', slug: 'region-run', name: 'Region Run',
        locationSlug: 'north-region', daysUntil: 10, displayDate: '2026-11-15', nextEditionDate: '2026-11-15',
    });
    const townEvent = makeEvent({
        id: 'event-town', slug: 'town-run', name: 'Town Run',
        locationSlug: 'akureyri', daysUntil: 11, displayDate: '2026-11-16', nextEditionDate: '2026-11-16',
    });
    const villageEvent = makeEvent({
        id: 'event-village', slug: 'village-run', name: 'Village Run',
        locationSlug: 'siglufjordur', daysUntil: 12, displayDate: '2026-11-17', nextEditionDate: '2026-11-17',
    });
    const elsewhereEvent = makeEvent({
        id: 'event-elsewhere', slug: 'elsewhere-run', name: 'Elsewhere Run',
        locationSlug: 'reykjavik', daysUntil: 13, displayDate: '2026-11-18', nextEditionDate: '2026-11-18',
    });

    // Shared by every test below: opens the Advanced Filters panel (the Location Autocomplete only
    // renders inside it), finds its input, and selects the given option by its rendered label text.
    async function selectLocation(label: string) {
        fireEvent.click(screen.getByText('filters').closest('button')!);
        const input = await screen.findByLabelText('Location') as HTMLInputElement;
        fireEvent.mouseDown(input);
        fireEvent.click(await screen.findByText(label));
    }

    it('handleLocationSelect: selecting a parent location matches that parent plus every descendant slug from the tree, not just its direct child', async () => {
        mockLocationTree.current = { tree: [regionNode], loading: false };
        mockEvents.current = [regionEvent, townEvent, villageEvent, elsewhereEvent];
        renderRacesPage('/events');

        await selectLocation('North Region');

        // Region (clicked), its direct child (Akureyri/town), and its grandchild (Siglufjordur/
        // village) must all match — proving the expansion walked two levels deep, not one.
        await waitFor(() => {
            expect(screen.getByText('Region Run')).not.toBeNull();
            expect(screen.getByText('Town Run')).not.toBeNull();
            expect(screen.getByText('Village Run')).not.toBeNull();
        });
        // An event in an unrelated location must still be excluded.
        expect(screen.queryByText('Elsewhere Run')).toBeNull();
    });

    it('resetAllFilters: clears the location filter back to no-selection, and the Location Autocomplete shows no selection afterward', async () => {
        mockLocationTree.current = { tree: [regionNode], loading: false };
        mockEvents.current = [regionEvent, townEvent, villageEvent, elsewhereEvent];
        renderRacesPage('/events');

        await selectLocation('North Region');
        await waitFor(() => expect(screen.queryByText('Elsewhere Run')).toBeNull());
        // The selected location renders as a removable Chip while active.
        expect(screen.getByText('North Region')).not.toBeNull();

        fireEvent.click(screen.getByTitle('Reset filters'));

        // Every event is back, including the previously-excluded one — the location filter (and
        // every other filter resetAllFilters touches) is fully cleared.
        await waitFor(() => {
            expect(screen.getByText('Elsewhere Run')).not.toBeNull();
        });
        // The Autocomplete's own value (its Chip tag) is gone, not just the in-memory filter —
        // this is the bug #2015's comment at RacesPage.tsx:403-409 describes resetAllFilters as
        // fixing (a prior setFilters(DEFAULT_FILTERS)-only reset left the dropdown showing a stale
        // selection). The dropdown is closed at this point, so 'North Region' can only still be in
        // the DOM as the Chip, not as a popper option.
        expect(screen.queryByText('North Region')).toBeNull();
    });

    it('writes only the top-level slug to the `locations` URL param after a parent selection, not the expanded descendant set', async () => {
        mockLocationTree.current = { tree: [regionNode], loading: false };
        mockEvents.current = [regionEvent, townEvent, villageEvent, elsewhereEvent];
        const { searchRef } = renderRacesPage('/events');

        await selectLocation('North Region');
        await waitFor(() => expect(screen.queryByText('Elsewhere Run')).toBeNull());

        await waitFor(() => expect(searchRef.current).toContain('locations=north-region'));
        // filters.locations (used only for in-memory matching) holds the expanded self+descendants
        // set — the URL must carry just the user's own top-level pick, per selectedLocationItems.
        expect(searchRef.current).not.toContain('akureyri');
        expect(searchRef.current).not.toContain('siglufjordur');
    });

    it('a fresh load with a `locations` URL param produces the same filtered event list as the equivalent manual selection', async () => {
        mockLocationTree.current = { tree: [regionNode], loading: false };
        mockEvents.current = [regionEvent, townEvent, villageEvent, elsewhereEvent];

        // Mirrors the restore effect's expansion (RacesPage.tsx:432-530) against the same tree and
        // events the select-handler test above used — a shared link for the parent's top-level
        // slug alone must restore to exactly the same self+descendants match set the handler
        // produces live, not a narrower or wider one.
        renderRacesPage('/events?locations=north-region');

        await waitFor(() => {
            expect(screen.getByText('Region Run')).not.toBeNull();
            expect(screen.getByText('Town Run')).not.toBeNull();
            expect(screen.getByText('Village Run')).not.toBeNull();
        });
        expect(screen.queryByText('Elsewhere Run')).toBeNull();
    });
});
