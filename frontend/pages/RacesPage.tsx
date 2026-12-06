import { lazy, Suspense, useMemo, useCallback, useState, useRef, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams, Link as RouterLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { usePageTitle } from '../hooks/usePageTitle';
import {
    Container,
    Typography,
    Box,
    Card,
    CardContent,
    CardActionArea,
    Alert,
    PaletteMode,
    Chip,
    Stack,
    TextField,
    InputAdornment,
    IconButton,
    alpha,
    useTheme,
    ToggleButtonGroup,
    ToggleButton,
    Tooltip,
    CircularProgress,
    Button,
    Collapse,
    Dialog,
    DialogTitle,
    DialogContent,
    DialogActions,
    FormControlLabel,
    Checkbox,
    Divider,
    Autocomplete,
    Fade,
    Select,
    MenuItem,
    Link,
    Fab,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import EmojiEventsIcon from '@mui/icons-material/EmojiEvents';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import QrCode2Icon from '@mui/icons-material/QrCode2';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';
import FormatListBulletedIcon from '@mui/icons-material/FormatListBulleted';
import { QRCodeSVG } from 'qrcode.react';
import HistoryIcon from '@mui/icons-material/History';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import ListIcon from '@mui/icons-material/List';
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import TableChartIcon from '@mui/icons-material/TableChart';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import FilterListIcon from '@mui/icons-material/FilterList';
import ShareIcon from '@mui/icons-material/Share';
import EventAvailableIcon from '@mui/icons-material/EventAvailable';
import RefreshIcon from '@mui/icons-material/Refresh';
import NearMeIcon from '@mui/icons-material/NearMe';
import SortIcon from '@mui/icons-material/Sort';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import Layout from '../components/Layout';
import PartnerLinks from '../components/PartnerLinks';
import RandomQuote from '../components/RandomQuote';
import RunningLoader from '../components/RunningLoader';
import EventDateBadge from '../components/EventDateBadge';
import SwipeableCard from '../components/SwipeableCard';
import VideocamIcon from '@mui/icons-material/Videocam';
import { useEvents, type EventSummary } from '../hooks/useEvents';
import { useLocationTree } from '../hooks/useLocations';
import type { LocationTreeNode } from '../hooks/useLocations';
import { API_URL, type TagInfo } from '../hooks/useTrails';
import { downloadIcs } from '../utils/calendarLinks';
import { useFeatureFlags } from '../hooks/useFeatureFlags';
import { toUserFriendlyFetchError } from '../utils/apiErrors';
import { getRecentRaceDistanceDisplay, getTicketStatusColor, groupDistances, isAllUnavailableForRegistration, hasRaceStarted, hasRegistrationClosed, isRegistrationRequired, isRegistrationRequiredForRace } from '../utils/ticketStatus';
import { formatDateRange, formatNextDate, getCountdownColor, getCountdownLabel, getEffectiveDaysUntil, getEventTypeColor, isEffectivelyCancelled, isEffectivelyUnconfirmed, isOngoingPastDayTwo, flattenEventRows, filterRowsByMonths, filterRowsByWeekRange, getRowDaysUntil, getWeekRange, sortByRecentlyCompletedDate, truncateWords, type FlattenedEventRow } from '../utils/eventUtils';
import { toCopyableEventRows, formatEventListForClipboard, formatListHeading, formatActiveFiltersSummary } from '../utils/copyListToClipboard';
import type { ActiveFilterLine } from '../utils/copyListToClipboard';
import { applyFilters, eventFiltersEqual, eventMonths, type EventFilters, type RaceDistanceBucket } from '../utils/eventFilters';
import { trackViewModeChange, trackSiteQROpen } from '../utils/analytics';
import { useLocalize } from '../utils/localize';
import { ActivityIcons } from '../utils/activityIcon';
import LandscapeIcon from '@mui/icons-material/Landscape';
import DirectionsRunIcon from '@mui/icons-material/DirectionsRun';
import HikingIcon from '@mui/icons-material/Hiking';
import DirectionsBikeIcon from '@mui/icons-material/DirectionsBike';
import CelebrationIcon from '@mui/icons-material/Celebration';
import FitnessCenterIcon from '@mui/icons-material/FitnessCenter';
import GrassIcon from '@mui/icons-material/Grass';
import PoolIcon from '@mui/icons-material/Pool';
import PetsIcon from '@mui/icons-material/Pets';
import { haversineKm, formatDistanceKm } from '../utils/geo';
import { useIcelandicHolidays } from '../hooks/useIcelandicHolidays';
import { useFavoriteEvents } from '../hooks/useFavoriteEvents';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import EventQRShare from '../components/EventQRShare';
import GalleryCompact from '../components/GalleryCompact';
import { NewYearSplitter } from '../components/NewYearSplitter';

const EventTableView = lazy(() => import('../components/EventTableView'));
const EventMapView = lazy(() => import('../components/EventMapView'));
import type { SortField, SortDir } from '../components/EventTableView';
import { sortOptionToTableSort, tableSortToSortOption, type EventSortOption } from '../utils/eventSort';

// #2001: Record<SortField, true> forces a compile error here if EventTableView's SortField union
// ever gains or loses a member without this object being updated in lockstep — TS rejects both a
// missing key and an excess one against a Record<SortField, true> type. VALID_SORT_FIELDS (used
// below to validate the `?sort=` URL param) is derived from this object's keys rather than
// hand-copied from the union, so the two can no longer drift apart silently.
const SORT_FIELD_MEMBERSHIP: Record<SortField, true> = {
    name: true, daysUntil: true, nextEditionDate: true, locationName: true, activityType: true, type: true, distance: true,
};
const VALID_SORT_FIELDS: SortField[] = Object.keys(SORT_FIELD_MEMBERSHIP) as SortField[];

type ViewMode = 'list' | 'map' | 'table';

// #2015: a flattened location-tree entry for the Location Autocomplete — mirrors TrailList.tsx's
// own locationMenuItems shape, minus the totalTrails suffix (events have no per-location count).
type LocationMenuItem = { slug: string; name: string; nameEn: string | null; depth: number };

// #1487: selectable filter pills in the filter panel need a >=44x44px touch target (iOS/Android
// a11y guideline) — MUI's size="small" Chip renders ~24px tall by default. Bumping both
// dimensions here, local to this file, rather than a blanket MuiChip theme override, which would
// also grow unrelated chips elsewhere (status/badge chips) that aren't filter pills.
const FILTER_CHIP_SX = { cursor: 'pointer', minHeight: 44, minWidth: 44 };

// #1510: a {key, label} option — shared shape for the race-distance bucket pills below. Looking a
// label up by key (used by the "Copy list" clipboard summary) and rendering the Chip for that same
// option (used by the filter panel) both read from one options array now, rather than each keeping
// its own hand-copied label map (see activeFilterLines below and PR #1508).
interface BucketOption<K extends string = string> {
    key: K;
    label: string;
}

function bucketLabel<K extends string>(options: readonly BucketOption<K>[], key: K): string {
    return options.find(opt => opt.key === key)?.label ?? key;
}


type RacesPageProps = {
    mode: PaletteMode;
    onToggleMode: () => void;
    showQuote?: boolean;
};


const DEFAULT_FILTERS: EventFilters = {
    activityTypes: [],
    months: [],
    locations: [],
    itraAny: false,
    itraPoints: [],
    certifications: [],
    championships: [],
    weekendOnly: false,
    thisWeekOnly: false,
    nextWeekOnly: false,
    mountainRaceOnly: false,
    favoritesOnly: false,
    distanceBuckets: [],
    confirmedDateOnly: false,
    openForRegistrationOnly: false,
    selectedTags: [],
};

const ACTIVITY_ICONS: Record<string, React.ReactNode> = {
    TrailRunning: <LandscapeIcon fontSize="small" />,
    Running: <DirectionsRunIcon fontSize="small" />,
    Hiking: <HikingIcon fontSize="small" />,
    Cycling: <DirectionsBikeIcon fontSize="small" />,
    FunRun: <CelebrationIcon fontSize="small" />,
    ObstacleCourse: <FitnessCenterIcon fontSize="small" />,
    CrossCountryRun: <GrassIcon fontSize="small" />,
    Swim: <PoolIcon fontSize="small" />,
    Canicross: <PetsIcon fontSize="small" />,
    IronMan: <FitnessCenterIcon fontSize="small" />,
};

export default function RacesPage({ mode, onToggleMode, showQuote = false }: RacesPageProps) {
    const { t, i18n } = useTranslation();
    const loc = useLocalize();
    usePageTitle(t('nav.events'));
    const { getHolidays } = useIcelandicHolidays();
    const { favoriteEvents, toggleFavoriteEvent, isFavoriteEvent } = useFavoriteEvents();
    const { events, loading, error, refresh } = useEvents();
    // #2017 round 2: `loading` is a plain boolean (react-query's isPending) — stable across
    // renders unlike `tree` itself, which defaults to a fresh `[]` literal on every render while
    // pending. Used below as the dependency that gates the hydration/write effects instead of the
    // locationMenuItems/descendantSlugs objects derived from `tree`, which would force those
    // effects to re-run on every render while the fetch is in flight (confirmed: this froze the
    // test suite — see the effects below for the full explanation).
    const { tree: locationTree, loading: locationTreeLoading } = useLocationTree();
    const queryClient = useQueryClient();
    const prefetchEvent = useCallback((slug: string) => {
        queryClient.prefetchQuery({
            queryKey: ['event', slug],
            queryFn: () => fetch(`${API_URL}/api/v1/events/${encodeURIComponent(slug)}`)
                .then(res => {
                    if (!res.ok) throw new Error('Failed to fetch event');
                    return res.json();
                }),
            staleTime: 15 * 60 * 1000,
        });
    }, [queryClient]);
    const { isEnabled } = useFeatureFlags();
    // #2016: gates event tag chips in list/table view, mirrors TrailCard.tsx:96. The existing
    // #1951 tag-filter dropdown (availableTags, further down) predates this flag and stays
    // ungated — out of scope here.
    const tagsEnabled = isEnabled('tags_page');
    const navigate = useNavigate();
    const theme = useTheme();
    const [searchParams, setSearchParams] = useSearchParams();
    const urlInitialized = useRef(false);

    const [search, setSearch] = useState('');
    // #985: default event search to upcoming-only; explicit escape hatch to broaden to
    // past-dated/dateless matches too. Reset whenever the search text itself changes (see the
    // onChange/clear handlers below) — a stale "include past" choice shouldn't carry over to a
    // brand new query.
    const [includeAllEvents, setIncludeAllEvents] = useState(false);
    const [showFilters, setShowFilters] = useState(false);
    const [linkCopied, setLinkCopied] = useState(false);
    const linkCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [listCopied, setListCopied] = useState(false);
    const listCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [filters, setFilters] = useState<EventFilters>(DEFAULT_FILTERS);
    // #2015: top-level, user-selected location items (for the Autocomplete's `value` and the
    // `locations` URL param) — distinct from filters.locations, which holds the self+descendants
    // expansion used to actually filter events. Mirrors TrailList.tsx's selectedLocationItems.
    const [selectedLocationItems, setSelectedLocationItems] = useState<LocationMenuItem[]>([]);
    // #2017 round 3: true once the hydration effect below has run with the tree actually settled
    // (!locationTreeLoading) at least once — only ever set true, never reset. The write effect
    // below gates on THIS, not on `!locationTreeLoading` directly: both effects fire in the same
    // commit when locationTreeLoading flips true→false, but the write effect's closure still sees
    // the *previous* render's selectedLocationItems ([] while loading) at that exact moment —
    // setSelectedLocationItems inside the hydration effect only takes effect on the *next* render,
    // it's not a live read. Gating the write effect on a plain boolean state (set in the same
    // batched update as setSelectedLocationItems, so both land together) means the write effect's
    // premature run during the transition commit sees locationHydrated still false and skips
    // entirely — it only writes `locations` once it re-runs on the next render, by which point its
    // closure has the corrected selectedLocationItems. A ref would be wrong here: mutating one
    // synchronously inside the hydration effect wouldn't make the write effect's *already-created*
    // closure (captured at the previous render) see the new value — only state participates in the
    // same batched re-render as setSelectedLocationItems.
    const [locationHydrated, setLocationHydrated] = useState(false);
    const [siteQROpen, setSiteQROpen] = useState(false);
    const [siteQRCopied, setSiteQRCopied] = useState(false);
    const siteQRCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // #1524: clear pending copy-revert timers on unmount — otherwise the
    // setXCopied(false) callback fires after unmount.
    useEffect(() => () => {
        if (linkCopiedTimer.current) clearTimeout(linkCopiedTimer.current);
        if (listCopiedTimer.current) clearTimeout(listCopiedTimer.current);
        if (siteQRCopiedTimer.current) clearTimeout(siteQRCopiedTimer.current);
    }, []);
    const [shareEventSlug, setShareEventSlug] = useState<string | null>(null);
    const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [locationLoading, setLocationLoading] = useState(false);
    const [locationDenied, setLocationDenied] = useState(false);
    // #1953: canonical sort state is now the table's raw SortField/SortDir pair, shared with the
    // `sort`/`dir` URL params (URL-read/write effects below) and EventTableView's column clicks —
    // the list-view dropdown's three named options are derived from it via eventSort.ts's
    // tableSortToSortOption/sortOptionToTableSort, not stored separately. Mirrors TrailList.tsx's
    // #1948 shape, minus the legacy-token disambiguation that one needs (no pre-existing `?sort=`
    // links to preserve for events).
    const [sortField, setSortField] = useState<SortField>('daysUntil');
    const [sortDir, setSortDir] = useState<SortDir>('asc');
    // Derived every render — tableSortToSortOption is pure and cheap, and a table-only field (e.g.
    // one picked by clicking a table-only column) has no dropdown equivalent, so this falls back
    // to 'date' without erroring per #1953's acceptance criteria.
    const sortBy: EventSortOption = tableSortToSortOption(sortField, sortDir) ?? 'date';
    const [pullOffset, setPullOffset] = useState(0);
    const [refreshing, setRefreshing] = useState(false);
    const [showSwipeHint, setShowSwipeHint] = useState(false);
    const touchStartY = useRef<number | null>(null);
    const PULL_THRESHOLD = 80;
    // Ticks every minute so the series-race "days until" chip rolls over at midnight for tabs
    // left open — day-granularity means sub-minute freshness isn't needed, so this stays cheap.
    // Mirrors EventTableView's nowMs pattern.
    const [nowMs, setNowMs] = useState(() => Date.now());
    useEffect(() => {
        const interval = setInterval(() => setNowMs(Date.now()), 60_000);
        return () => clearInterval(interval);
    }, []);

    const handlePullStart = (e: React.TouchEvent) => {
        if (window.scrollY === 0) touchStartY.current = e.touches[0].clientY;
    };
    const handlePullMove = (e: React.TouchEvent) => {
        if (touchStartY.current === null || refreshing) return;
        const delta = e.touches[0].clientY - touchStartY.current;
        if (delta > 0) setPullOffset(Math.min(delta * 0.4, PULL_THRESHOLD + 20));
    };
    const handlePullEnd = async () => {
        if (pullOffset >= PULL_THRESHOLD) {
            setRefreshing(true);
            await refresh();
            setRefreshing(false);
        }
        setPullOffset(0);
        touchStartY.current = null;
    };

    useEffect(() => {
        if (!navigator.geolocation) return;
        navigator.geolocation.getCurrentPosition(
            pos => setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            err => { if (err.code === err.PERMISSION_DENIED) setLocationDenied(true); },
        );
    }, []);

    // #1953: applies one of the dropdown's 3 named options to the shared sortField/sortDir state
    // via eventSort.ts's sortOptionToTableSort — used by handleSortChange below instead of its old
    // direct setSortBy calls.
    const applySortOption = (option: EventSortOption) => {
        const mapped = sortOptionToTableSort(option);
        setSortField(mapped.field);
        setSortDir(mapped.dir);
    };

    const handleSortChange = (value: 'date' | 'distance' | 'name') => {
        if (value !== 'distance') { applySortOption(value); return; }
        if (userLocation) { applySortOption('distance'); return; }
        if (!navigator.geolocation) return;
        setLocationLoading(true);
        navigator.geolocation.getCurrentPosition(
            pos => {
                setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
                setLocationDenied(false);
                applySortOption('distance');
                setLocationLoading(false);
            },
            err => {
                if (err.code === err.PERMISSION_DENIED) setLocationDenied(true);
                setLocationLoading(false);
            },
        );
    };

    // #1953: EventTableView's column clicks now call this instead of owning their own sortField/
    // sortDir state — same toggle-direction-on-repeat-click shape the component used to have
    // internally.
    const handleTableSortChange = (field: SortField) => {
        if (sortField === field) {
            setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortDir('asc');
        }
    };

    // One-time swipe hint: show a brief peek animation on the first upcoming card
    useEffect(() => {
        try {
            if (localStorage.getItem('utanvega-swipe-hint-seen')) return;
        } catch { return; }
        const timer = setTimeout(() => {
            setShowSwipeHint(true);
            setTimeout(() => {
                setShowSwipeHint(false);
                try { localStorage.setItem('utanvega-swipe-hint-seen', '1'); } catch { /* */ }
            }, 800);
        }, 1200);
        return () => clearTimeout(timer);
    }, []);

    const viewModeFromUrl = searchParams.get('view');
    const viewMode: ViewMode = (viewModeFromUrl === 'list' || viewModeFromUrl === 'map' || viewModeFromUrl === 'table')
        ? viewModeFromUrl
        : (() => { try { const s = localStorage.getItem('utanvega-events-view-mode'); return (s === 'list' || s === 'map' || s === 'table') ? s : 'list'; } catch { return 'list'; } })();
    const setViewMode = (v: ViewMode) => {
        setSearchParams(prev => { const next = new URLSearchParams(prev); next.set('view', v); return next; }, { replace: true });
        try { localStorage.setItem('utanvega-events-view-mode', v); } catch { /* */ }
        trackViewModeChange('events', v);
    };

    // #2015: flatten the location tree into a depth-ordered list + a slug→descendant-slugs map,
    // same shape/approach as TrailList.tsx's locationMenuItems/descendantSlugs — used below to
    // expand a parent-location selection to itself + every descendant for OR-based event
    // matching, and to render the Location Autocomplete's options in tree order.
    const { locationMenuItems, descendantSlugs } = useMemo(() => {
        const items: LocationMenuItem[] = [];
        const descendants = new Map<string, Set<string>>();

        function flatten(nodes: LocationTreeNode[], depth: number): string[] {
            const allSlugs: string[] = [];
            for (const node of nodes) {
                items.push({ slug: node.slug, name: node.name, nameEn: node.nameEn, depth });
                const childSlugs = flatten(node.children, depth + 1);
                descendants.set(node.slug, new Set(childSlugs));
                allSlugs.push(node.slug, ...childSlugs);
            }
            return allSlugs;
        }

        flatten(locationTree, 0);
        return { locationMenuItems: items, descendantSlugs: descendants };
    }, [locationTree]);

    // #2015: the "reset filters" buttons below used to just setFilters(DEFAULT_FILTERS), which
    // zeroed filters.locations but left selectedLocationItems (the Autocomplete's own value/tags
    // state) stale — the dropdown would keep showing a selected location after a reset.
    const resetAllFilters = () => {
        setFilters(DEFAULT_FILTERS);
        setSelectedLocationItems([]);
    };

    // #2015: expands a selection to itself + every descendant slug (pattern: TrailList.tsx's
    // handleLocationSelect) so picking a parent location (e.g. "Norðurland eystra") also matches
    // events in a child location (e.g. "Akureyri"). selectedLocationItems stays top-level-only —
    // it's what's shown as Autocomplete tags and written to the `locations` URL param; the
    // expanded set only ever lives in filters.locations, used by applyFilters/eventFilters.ts.
    const handleLocationSelect = (items: LocationMenuItem[]) => {
        setSelectedLocationItems(items);
        const expanded = new Set<string>();
        for (const item of items) {
            expanded.add(item.slug);
            (descendantSlugs.get(item.slug) ?? new Set()).forEach(s => expanded.add(s));
        }
        setFilters(f => ({ ...f, locations: Array.from(expanded) }));
    };

    // #1026: Re-derive filters from URL params on every `searchParams` change, not just on
    // mount — React Router doesn't remount this component for a same-route navigation (e.g.
    // SpotlightSearch's "all results for ..." link, or a nav-menu click back to a bare
    // `/events`), so a one-shot effect left local state stale until a manual refresh forced a
    // remount. Symmetric by design: every field is set from its param when present and reset to
    // its default when absent, mirroring the state→URL effect below in the opposite direction.
    useEffect(() => {
        const activity = searchParams.get('activity');
        const months = searchParams.get('months');
        const locations = searchParams.get('locations');
        const itraAny = searchParams.get('itraAny') === 'true';
        const itraPoints = searchParams.get('itraPoints');
        const certs = searchParams.get('certs');
        const champs = searchParams.get('champs');
        const distance = searchParams.get('distance');
        const tags = searchParams.get('tags');
        const q = searchParams.get('q');
        const all = searchParams.get('all');
        const VALID_BUCKETS: RaceDistanceBucket[] = ['<10', '10-21', '21-42', '42-100', '100+'];
        // #1953: `sort` is a raw EventTableView SortField name (table-field vocabulary — see
        // eventSort.ts), not one of the list-view dropdown's 3 named options; `dir` defaults to
        // 'asc' when absent/invalid. VALID_SORT_FIELDS (module-level, #2001) is compile-checked
        // against EventTableView's own SortField union rather than hand-copied.
        const sortParam = searchParams.get('sort');
        const dirParam = searchParams.get('dir');

        // #2015: the URL only ever carries the top-level slug(s) the user picked (see the
        // state→URL sync effect below) — restore the matching tree-flattened items for the
        // Autocomplete's `value`/tags, then expand to self+descendants for the actual filter.
        // `locationMenuItems` is empty until useLocationTree's fetch resolves, in which case this
        // falls back to [] for this pass; adding it to this effect's deps below re-runs the whole
        // effect once the tree arrives, correcting both selectedLocationItems and filters.locations.
        const topLevelLocationSlugs = locations ? locations.split(',') : [];
        const restoredLocationItems = locationMenuItems.filter(item => topLevelLocationSlugs.includes(item.slug));
        const expandedLocationSlugs = new Set<string>();
        for (const item of restoredLocationItems) {
            expandedLocationSlugs.add(item.slug);
            (descendantSlugs.get(item.slug) ?? new Set()).forEach(s => expandedLocationSlugs.add(s));
        }

        const next: EventFilters = {
            activityTypes: activity ? activity.split(',') : [],
            // URL is 1-indexed (human-facing month numbers, e.g. months=12 for December) while
            // internal filter state stays 0-indexed (JS Date.getMonth() convention, used by pill
            // selection and eventHasMonthInSet) — convert at this boundary only.
            months: months ? months.split(',').map(n => Number(n) - 1) : [],
            locations: Array.from(expandedLocationSlugs),
            itraAny,
            // itraAny and itraPoints are mutually exclusive filters (see activeFilterCount below,
            // which treats them as alternatives) — mirrors the state→URL sync effect's equivalent
            // gating below (line 331) in the opposite direction.
            itraPoints: !itraAny && itraPoints ? itraPoints.split(',').map(Number) : [],
            certifications: certs ? certs.split(',') : [],
            championships: champs ? champs.split(',') : [],
            distanceBuckets: distance ? distance.split(',').filter((b): b is RaceDistanceBucket => VALID_BUCKETS.includes(b as RaceDistanceBucket)) : [],
            weekendOnly: searchParams.get('weekend') === 'true',
            thisWeekOnly: searchParams.get('thisWeek') === 'true',
            nextWeekOnly: searchParams.get('nextWeek') === 'true',
            mountainRaceOnly: searchParams.get('mountain') === 'true',
            favoritesOnly: searchParams.get('favorites') === 'true',
            confirmedDateOnly: searchParams.get('confirmed') === 'true',
            openForRegistrationOnly: searchParams.get('openReg') === 'true',
            selectedTags: tags ? tags.split(',') : [],
        };

        setSearch(q ?? '');
        // Value-equality bail-out, same reasoning as the setFilters call below: useLocationTree's
        // `tree` defaults to a fresh `[]` literal on every render while its fetch is still
        // pending, so locationMenuItems/descendantSlugs (this effect's deps, below) get a new-but-
        // empty reference on every render until the tree arrives — without this guard, an
        // unconditional setSelectedLocationItems(restoredLocationItems) would hand React a new
        // array reference every single time, forcing a re-render, which recomputes those unstable
        // deps again, which reruns this effect again: an infinite loop, not just an extra render.
        setSelectedLocationItems(prev => {
            const prevSlugs = prev.map(item => item.slug);
            const nextSlugs = restoredLocationItems.map(item => item.slug);
            const same = prevSlugs.length === nextSlugs.length && prevSlugs.every((s, i) => s === nextSlugs[i]);
            return same ? prev : restoredLocationItems;
        });
        // #2017 round 3: only flip once the tree has actually settled — restoredLocationItems is
        // computed from locationMenuItems, which is still [] while loading, so marking "hydrated"
        // any earlier would let the write effect below treat an empty, not-yet-real selection as
        // final. Batched in the same effect flush as the setSelectedLocationItems call above, so
        // React applies both together on the next render — the write effect's gate (see below) and
        // its reading of selectedLocationItems become correct in that same next render, together.
        if (!locationTreeLoading) setLocationHydrated(true);
        // #985: Spotlight's "all results for ..." row links here with q + all=true — arrive with
        // the future-only restriction already lifted, matching search box pre-filled. Resets to
        // false whenever `all` isn't set so a stale "include past" choice doesn't carry over from
        // a previous query (including one left over from before a same-route navigation).
        setIncludeAllEvents(!!q && all === 'true');
        // Value-equality bail-out: re-running this effect when local state already matches the
        // URL (e.g. right after the sync effect below wrote it) must not replace `filters` with a
        // new-but-equal object, or the two effects would ping-pong off each other's re-renders.
        setFilters(prev => (eventFiltersEqual(prev, next) ? prev : next));
        // #1953: reset to the shared default (daysUntil/asc) when `sort` is absent/invalid —
        // mirrors every other field in this effect's symmetric read/reset shape. setState with an
        // unchanged primitive value is a no-op, so this is safe to call unconditionally on every
        // searchParams change without its own value-equality bail-out.
        if (sortParam && (VALID_SORT_FIELDS as string[]).includes(sortParam)) {
            setSortField(sortParam as SortField);
            setSortDir(dirParam === 'desc' ? 'desc' : 'asc');
        } else {
            setSortField('daysUntil');
            setSortDir('asc');
        }
    // #2015/#2017 round 2: locationTreeLoading (a stable boolean) is the dependency, not
    // locationMenuItems/descendantSlugs themselves — those are read inside the effect body but
    // deliberately left off this list. useLocationTree's `tree` defaults to a fresh `[]` literal
    // on every render while its fetch is pending, so locationMenuItems/descendantSlugs (derived
    // from `tree`) get a new-but-equal reference on every render until it resolves; listing them
    // here would make React treat every render as "a dependency changed" and re-run this effect
    // every time, which in turn calls setSelectedLocationItems/setFilters on every render too —
    // confirmed empirically to balloon a 15s test run into one that never finished. locationTreeLoading
    // flips exactly once (true → false) when the fetch settles, which is the one moment this effect
    // actually needs to re-run to correct a `locations` URL param that arrived before the tree did.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParams, locationTreeLoading]);

    // Sync filters → URL params (skip defaults to keep URL clean)
    useEffect(() => {
        if (!urlInitialized.current) return;
        // Start from current params so we preserve the 'view' param managed by setViewMode
        const params = new URLSearchParams(searchParams);

        const set = (key: string, val: string | null) => {
            if (val) params.set(key, val); else params.delete(key);
        };

        set('q', search || null);
        set('all', search && includeAllEvents ? 'true' : null);
        set('activity', filters.activityTypes.length ? filters.activityTypes.join(',') : null);
        // Convert back to 1-indexed for the URL — mirrors the parse effect above.
        set('months', filters.months.length ? filters.months.map(m => m + 1).join(',') : null);
        // #2015: write only the top-level, user-selected slugs — never the expanded
        // self+descendants set that lives in filters.locations (used for in-memory filtering only).
        // #2017 round 3: gated on `locationHydrated` state, NOT `!locationTreeLoading` directly.
        // Round 2 gated on !locationTreeLoading here and that alone is still wrong: on the exact
        // commit where locationTreeLoading flips true→false, this effect and the hydration effect
        // above both fire — hydration's setSelectedLocationItems call only takes effect on the
        // *next* render, so this effect's closure, in that same commit, still reads the *previous*
        // render's selectedLocationItems ([] while the tree was loading). Gating on
        // !locationTreeLoading would pass right then and write `locations: null`, wiping the very
        // param hydration is restoring in the same breath. `locationHydrated` is set via the same
        // batched state update as setSelectedLocationItems (see the hydration effect above), so by
        // the time this effect re-runs with locationHydrated === true, selectedLocationItems has
        // already landed too — both correct, together, one render later.
        if (locationHydrated) {
            set('locations', selectedLocationItems.length ? selectedLocationItems.map(i => i.slug).join(',') : null);
        }
        set('itraAny', filters.itraAny ? 'true' : null);
        set('itraPoints', !filters.itraAny && filters.itraPoints.length ? filters.itraPoints.join(',') : null);
        set('certs', filters.certifications.length ? filters.certifications.join(',') : null);
        set('champs', filters.championships.length ? filters.championships.join(',') : null);
        set('distance', filters.distanceBuckets.length ? filters.distanceBuckets.join(',') : null);
        set('weekend', filters.weekendOnly ? 'true' : null);
        set('thisWeek', filters.thisWeekOnly ? 'true' : null);
        set('nextWeek', filters.nextWeekOnly ? 'true' : null);
        set('mountain', filters.mountainRaceOnly ? 'true' : null);
        set('favorites', filters.favoritesOnly ? 'true' : null);
        set('confirmed', filters.confirmedDateOnly ? 'true' : null);
        set('openReg', filters.openForRegistrationOnly ? 'true' : null);
        set('tags', filters.selectedTags.length ? filters.selectedTags.join(',') : null);
        // #1953: skip the default (daysUntil/asc) to keep the URL clean, same as every other field
        // above — written as the raw SortField name, not a dropdown option (see eventSort.ts).
        const sortIsDefault = sortField === 'daysUntil' && sortDir === 'asc';
        set('sort', sortIsDefault ? null : sortField);
        set('dir', sortIsDefault ? null : sortDir);

        // #1026: the hydration effect above now reacts to every `searchParams` change (not just
        // mount), so skip the actual navigation when nothing would change — otherwise writing an
        // identical URL would hand hydration a "new" searchParams reference and the two effects
        // would replaceState back and forth indefinitely.
        if (params.toString() !== searchParams.toString()) {
            setSearchParams(params, { replace: true });
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [search, filters, includeAllEvents, sortField, sortDir, selectedLocationItems, locationHydrated]);

    // Set urlInitialized after the sync effect so the sync effect skips the first render
    useEffect(() => { urlInitialized.current = true; }, []);

    const activeFilterCount = useMemo(() =>
        filters.activityTypes.length +
        (filters.months.length > 0 ? 1 : 0) +
        // #2015: count the user's top-level picks, not filters.locations.length — that field now
        // holds the self+descendants expansion, which would inflate this count by however many
        // child locations a selected parent has.
        selectedLocationItems.length +
        (filters.itraAny ? 1 : filters.itraPoints.length) +
        filters.certifications.length +
        filters.championships.length +
        (filters.weekendOnly ? 1 : 0) +
        (filters.thisWeekOnly ? 1 : 0) +
        (filters.nextWeekOnly ? 1 : 0) +
        (filters.mountainRaceOnly ? 1 : 0) +
        (filters.favoritesOnly ? 1 : 0) +
        (filters.confirmedDateOnly ? 1 : 0) +
        (filters.openForRegistrationOnly ? 1 : 0) +
        filters.distanceBuckets.length +
        filters.selectedTags.length,
    [filters, selectedLocationItems]);

    // #1510: shared by the activeFilterLines memo below and the matching Chip-rendering section
    // further down this file — was a hand-copied label map duplicated between the two (see PR
    // #1508's comment here, now superseded). Same key/label set as TrailList.tsx's own
    // lengthBucketOptions, but kept page-scoped rather than hoisted into a cross-page helper: trail
    // length and race distance are different filter concepts that happen to share bucket wording.
    const distanceBucketOptions = useMemo((): BucketOption<RaceDistanceBucket>[] => [
        { key: '<10', label: '< 10 km' },
        { key: '10-21', label: '10–21 km' },
        { key: '21-42', label: t('filters.halfMarathon', 'Half–Marathon') },
        { key: '42-100', label: t('filters.marathonTo100', 'Marathon–100 km') },
        { key: '100+', label: '100 km+' },
    ], [t]);

    // #1951: client-derived from the already-loaded events' own `tags` field — mirrors
    // TrailList.tsx's availableTags memo, no separate tags endpoint.
    // #1998: built from `visible` (Hidden/Unlisted excluded), same predicate as filterOptions/
    // pillMeta/filtered below — otherwise a tag only on a Hidden/Unlisted event renders as a chip
    // that dead-ends the visible list to zero results when selected.
    const availableTags = useMemo(() => {
        const visible = events.filter(e => e.status !== 'Hidden' && e.status !== 'Unlisted');
        const tagMap = new Map<string, { name: string; nameEn: string | null; slug: string; color: string | null }>();
        visible.forEach(e => e.tags?.forEach(tag => {
            if (!tagMap.has(tag.slug)) tagMap.set(tag.slug, tag);
        }));
        return Array.from(tagMap.values()).sort((a, b) => (loc(a.name, a.nameEn) ?? a.name).localeCompare(loc(b.name, b.nameEn) ?? b.name));
    }, [events, loc]);

    // #1495/#1510: one Key: Value line per currently active filter for the "Copy list" clipboard
    // text's "Filters:" section, same sections/order as activeFilterCount above. Race-distance
    // labels are looked up from distanceBucketOptions above (also used by the matching
    // Chip-rendering section further down this file) via bucketLabel() — a single source of truth
    // instead of the hand-copied label map PR #1508 left here.
    const activeFilterLines = useMemo((): ActiveFilterLine[] => {
        const lines: ActiveFilterLine[] = [];

        if (filters.activityTypes.length > 0) {
            lines.push({
                label: t('races.filters.activityType'),
                value: filters.activityTypes.map(type => t(`races.activityTypes.${type}`, type)).join(', '),
            });
        }

        if (filters.months.length > 0) {
            const months = t('races.months', { returnObjects: true }) as string[];
            lines.push({ label: t('races.filters.month', 'Month'), value: filters.months.map(idx => months[idx]).join(', ') });
        }

        if (selectedLocationItems.length > 0) {
            // #2015: display the user's top-level picks by name, not filters.locations — that
            // field now holds slugs (self+descendants expanded), not display names.
            lines.push({ label: t('trail.location'), value: selectedLocationItems.map(item => loc(item.name, item.nameEn) ?? item.name).join(', ') });
        }

        if (filters.itraAny) {
            lines.push({ label: 'ITRA', value: '✓' });
        } else if (filters.itraPoints.length > 0) {
            lines.push({ label: t('races.filters.itraPoints'), value: filters.itraPoints.map(pts => `ITRA ${pts}`).join(', ') });
        }

        if (filters.certifications.length > 0) {
            lines.push({ label: t('races.filters.certifications'), value: filters.certifications.join(', ') });
        }

        if (filters.championships.length > 0) {
            lines.push({ label: t('races.filters.championships'), value: filters.championships.join(', ') });
        }

        if (filters.weekendOnly) {
            lines.push({ label: t('races.filters.weekendOnly'), value: '✓' });
        }

        if (filters.thisWeekOnly) {
            lines.push({ label: t('races.filters.thisWeek'), value: '✓' });
        }

        if (filters.nextWeekOnly) {
            lines.push({ label: t('races.filters.nextWeek'), value: '✓' });
        }

        if (filters.mountainRaceOnly) {
            lines.push({ label: t('races.mountainRace', 'Mountain race'), value: '✓' });
        }

        if (filters.favoritesOnly) {
            lines.push({ label: t('races.filters.favoritesOnly'), value: '✓' });
        }

        if (filters.confirmedDateOnly) {
            lines.push({ label: t('races.filters.confirmedDateOnly'), value: '✓' });
        }

        if (filters.openForRegistrationOnly) {
            lines.push({ label: t('races.filters.openForRegistration'), value: '✓' });
        }

        if (filters.distanceBuckets.length > 0) {
            lines.push({
                label: t('races.filters.raceDistance', 'Race distance'),
                value: filters.distanceBuckets.map(b => bucketLabel(distanceBucketOptions, b)).join(', '),
            });
        }

        if (filters.selectedTags.length > 0) {
            const names = filters.selectedTags.map(slug => {
                const tag = availableTags.find(candidate => candidate.slug === slug);
                return tag ? (loc(tag.name, tag.nameEn) ?? tag.name) : slug;
            });
            lines.push({ label: t('filters.tags'), value: names.join(', ') });
        }

        return lines;
    }, [filters, t, distanceBucketOptions, availableTags, loc, selectedLocationItems]);

    const filterOptions = useMemo(() => {
        const visible = events.filter(e => e.status !== 'Hidden' && e.status !== 'Unlisted');
        const activityTypes = [...new Set(visible.map(e => e.activityType))].sort();
        const certifications = [...new Set(visible.flatMap(e => e.certifications ?? []))].sort();
        const championships = [...new Set(visible.flatMap(e => e.championshipCategories ?? []))].sort();
        return { activityTypes, certifications, championships };
    }, [events]);

    const monthNames = t('races.months', { returnObjects: true }) as string[];

    // Pill visibility: derived from all events (not filtered) so pills don't disappear
    const pillMeta = useMemo(() => {
        const visible = events.filter(e => e.status !== 'Hidden' && e.status !== 'Unlisted');
        return {
            hasTrailRun: visible.some(e => e.activityType === 'TrailRunning'),
            hasRun: visible.some(e => e.activityType === 'Running'),
            hasItra: visible.some(e => e.itraPoints && e.itraPoints.length > 0),
        };
    }, [events]);

    const toggleActivity = useCallback((type: string) =>
        setFilters(f => ({
            ...f,
            activityTypes: f.activityTypes.includes(type)
                ? f.activityTypes.filter(x => x !== type)
                : [...f.activityTypes, type],
        })), []);

    const toggleMonth = useCallback((idx: number) =>
        setFilters(f => ({
            ...f,
            months: f.months.includes(idx) ? f.months.filter(m => m !== idx) : [...f.months, idx],
        })), []);

    // #2016: in-place tag toggle for chips clicked on an event card/table row — same add/remove
    // logic as the #1951 filter-dropdown chip (line ~1300), reused here so clicking a tag chip on
    // a card narrows the list the same way the dropdown does, without navigating away.
    const toggleTag = useCallback((slug: string) =>
        setFilters(f => ({
            ...f,
            selectedTags: f.selectedTags.includes(slug) ? f.selectedTags.filter(s => s !== slug) : [...f.selectedTags, slug],
        })), []);

    // #2016: tag chip row shared by RacesPage's three event-card render blocks (list view only —
    // EventTableView renders its own compact cell). Mirrors TrailCard.tsx:431-450's chip styling
    // (filled+tag.color when set, outlined otherwise). Returns null when tags are off or the event
    // has none, so no empty row is left behind.
    const renderEventTagChips = useCallback((tags: TagInfo[] | null | undefined) => {
        if (!tagsEnabled || !tags || tags.length === 0) return null;
        return (
            <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: 0.5 }}>
                {tags.map(tag => (
                    <Chip
                        key={tag.slug}
                        label={loc(tag.name, tag.nameEn) ?? tag.name}
                        size="small"
                        onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggleTag(tag.slug); }}
                        sx={{
                            backgroundColor: tag.color || undefined,
                            color: tag.color ? '#fff' : undefined,
                            fontSize: '0.7rem',
                            cursor: 'pointer',
                        }}
                        variant={tag.color ? 'filled' : 'outlined'}
                    />
                ))}
            </Stack>
        );
    }, [tagsEnabled, loc, toggleTag]);

    const filtered = useMemo(() => {
        const q = search.toLowerCase().trim();
        const visible = events.filter(c => c.status !== 'Hidden' && c.status !== 'Unlisted');
        const result = applyFilters(visible, filters, q, favoriteEvents, includeAllEvents);

        // Sort: Active/Upcoming first, Cancelled last; then by upcoming date, then name
        return result.sort((a, b) => {
            const cancelledA = isEffectivelyCancelled(a) ? 1 : 0;
            const cancelledB = isEffectivelyCancelled(b) ? 1 : 0;
            if (cancelledA !== cancelledB) return cancelledA - cancelledB;

            if (a.daysUntil !== null && b.daysUntil !== null) {
                if (a.daysUntil >= 0 && b.daysUntil >= 0) return a.daysUntil - b.daysUntil;
                if (a.daysUntil >= 0) return -1;
                if (b.daysUntil >= 0) return 1;
                return b.daysUntil - a.daysUntil;
            }
            if (a.daysUntil !== null) return -1;
            if (b.daysUntil !== null) return 1;
            return (loc(a.name, a.nameEn) ?? a.name).localeCompare(loc(b.name, b.nameEn) ?? b.name, 'is');
        });
    }, [events, search, filters, loc, favoriteEvents, includeAllEvents]);

    // #985: whether lifting the future-only restriction (with every other current filter held
    // fixed) would actually surface more matches — drives the "Show all events for ..." link's
    // visibility. Only relevant while a search is active; empty search is never restricted.
    const hasMoreEventsIncludingPast = useMemo(() => {
        const q = search.toLowerCase().trim();
        if (!q) return false;
        const visible = events.filter(e => e.status !== 'Hidden' && e.status !== 'Unlisted');
        const futureOnly = applyFilters(visible, filters, q, favoriteEvents, false);
        const includingPast = applyFilters(visible, filters, q, favoriteEvents, true);
        return includingPast.length > futureOnly.length;
    }, [events, search, filters, favoriteEvents]);

    // Month pills reflect all active filters except month — so selecting "Trail Run"
    // collapses months with no trail runs, but active month pills don't fight each other.
    // #1427: a Series event's own displayDate/nextEditionDate only ever names its season's first
    // race, so collecting months from that alone (as before) never rendered a chip for a later
    // month even when a real race falls in it — eventMonths also collects every seriesRaces date's
    // month, mirroring eventHasMonthInSet's two sources.
    const monthsWithEvents = useMemo(() => {
        const q = search.toLowerCase().trim();
        const visible = events.filter(e => e.status !== 'Hidden' && e.status !== 'Unlisted');
        const result = applyFilters(visible, filters, q, favoriteEvents, includeAllEvents, true);
        return new Set(result.flatMap(e => eventMonths(e)));
    }, [events, search, filters, favoriteEvents, includeAllEvents]);

    const sortedFiltered = useMemo(() => {
        if (sortBy === 'distance' && userLocation) {
            const getKm = (e: EventSummary) =>
                e.gpxPointLat != null && e.gpxPointLng != null
                    ? haversineKm(userLocation.lat, userLocation.lng, e.gpxPointLat, e.gpxPointLng)
                    : null;
            return [...filtered].sort((a, b) => {
                const da = getKm(a);
                const db = getKm(b);
                if (da == null && db == null) return 0;
                if (da == null) return 1;
                if (db == null) return -1;
                return da - db;
            });
        }
        if (sortBy === 'name') {
            return [...filtered].sort((a, b) => (loc(a.name, a.nameEn) ?? a.name).localeCompare(loc(b.name, b.nameEn) ?? b.name, 'is'));
        }
        return filtered;
    }, [filtered, sortBy, userLocation, loc]);

    const { justRaced, upcoming } = useMemo(() => {
        const isRecentlyCompleted = (c: EventSummary) =>
            c.daysUntil != null && c.daysUntil < 0 && c.daysUntil >= -3 && !isEffectivelyCancelled(c);
        const jr = sortedFiltered.filter(isRecentlyCompleted);
        // #1244: a Series event's season edition can still read as "ongoing" (or even upcoming)
        // while one of its individual races just finished — so unlike isRecentlyCompleted above,
        // this must not be mutually exclusive with `upcoming`: the event keeps its place there via
        // its next race, and also gets a "Nýlokið" card for the one that just raced.
        const seriesJustRaced = sortedFiltered.filter(c => c.recentlyCompletedSeriesRace != null && !isRecentlyCompleted(c));
        const up = sortedFiltered.filter(c => !isRecentlyCompleted(c));
        // #1305: jr/seriesJustRaced both inherit sortedFiltered's *upcoming* order (date/distance/
        // name), which has nothing to do with how recently each actually finished — re-sort the
        // combined list oldest-of-the-recently-completed first, by actual completion date.
        const combinedJustRaced = sortByRecentlyCompletedDate([...jr, ...seriesJustRaced]);
        return { justRaced: combinedJustRaced, upcoming: up };
    }, [sortedFiltered]);
    // #1333: shared by flattenedUpcoming below and EventTableView's row-level week filter, so both
    // views narrow a Series event's exploded rows down to the same week-range boundary.
    const weekRange = useMemo(
        () => filters.thisWeekOnly ? getWeekRange('this') : filters.nextWeekOnly ? getWeekRange('next') : null,
        [filters.thisWeekOnly, filters.nextWeekOnly],
    );

    const flattenedUpcoming = useMemo((): FlattenedEventRow[] => {
        // Unlike EventTableView.tsx's equivalent call site, no defensive spread is needed here —
        // react-hooks/immutability doesn't flag this file's in-place .sort() below as mutating
        // flattenEventRows()'s return value.
        // includeRecentlyCompleted: false — this list already excludes recently-completed events via
        // `upcoming` above, and the dedicated "Nýlokið" card (justRaced, below) covers series races;
        // flattening recentlyCompletedSeriesRace into this list too would show it twice.
        const rows = flattenEventRows(upcoming, false);
        if (sortBy === 'date') {
            rows.sort((a, b) => {
                const dateA = a.rowDate;
                const dateB = b.rowDate;
                if (!dateA && !dateB) return 0;
                if (!dateA) return 1;
                if (!dateB) return -1;
                return dateA < dateB ? -1 : dateA > dateB ? 1 : 0;
            });
        }
        // #1333: `upcoming` kept a Series event whole once any one seriesRaces entry qualified for
        // thisWeekOnly/nextWeekOnly, so flattenEventRows above still explodes every race into its
        // own row — narrow back down to just the row(s) actually in the selected week.
        // #1427: same narrowing for the month-pill filter — eventHasMonthInSet (eventFilters.ts)
        // kept a Series event whole once any one seriesRaces entry matched a selected month.
        return filterRowsByMonths(filterRowsByWeekRange(rows, weekRange), filters.months);
    }, [upcoming, sortBy, weekRange, filters.months]);

    if (loading) {
        return (
            <Layout mode={mode} onToggleMode={onToggleMode}>
                <RunningLoader />
            </Layout>
        );
    }

    if (error) {
        return (
            <Layout mode={mode} onToggleMode={onToggleMode}>
                <Container maxWidth="md" sx={{ py: 4 }}>
                    <Alert severity="error">{toUserFriendlyFetchError(error, t('common.dataLoadUnavailable'))}</Alert>
                </Container>
            </Layout>
        );
    }

    return (
        <Layout mode={mode} onToggleMode={onToggleMode} maxWidth={viewMode === 'table' ? 'lg' : 'md'} bottomContent={<PartnerLinks />} breadcrumb={[{ label: t('nav.events') }]}>
            {showQuote && isEnabled('random_quote') && <RandomQuote />}
            <Container
                maxWidth={viewMode === 'table' ? 'lg' : 'md'}
                sx={{ pt: 1, pb: 3 }}
                onTouchStart={handlePullStart}
                onTouchMove={handlePullMove}
                onTouchEnd={handlePullEnd}
            >
                {/* Pull-to-refresh indicator */}
                <Fade in={pullOffset > 10} unmountOnExit>
                    <Box sx={{ display: 'flex', justifyContent: 'center', mb: 1, height: 32, alignItems: 'center' }}>
                        {refreshing ? (
                            <CircularProgress size={24} />
                        ) : (
                            <RefreshIcon
                                sx={{
                                    fontSize: 28,
                                    color: pullOffset >= PULL_THRESHOLD ? 'primary.main' : 'text.disabled',
                                    transform: `rotate(${(pullOffset / PULL_THRESHOLD) * 360}deg)`,
                                    transition: 'color 0.2s',
                                }}
                            />
                        )}
                    </Box>
                </Fade>
                {/* Search + filter icon */}
                <TextField
                    placeholder={t('races.searchPlaceholder')}
                    value={search}
                    onChange={e => { setSearch(e.target.value); setIncludeAllEvents(false); }}
                    fullWidth
                    size="small"
                    sx={{ mb: 1 }}
                    InputProps={{
                        startAdornment: (
                            <InputAdornment position="start">
                                <SearchIcon fontSize="small" />
                            </InputAdornment>
                        ),
                        endAdornment: (
                            <InputAdornment position="end">
                                {search && (
                                    <IconButton size="small" onClick={() => { setSearch(''); setIncludeAllEvents(false); }} sx={{ mr: 0.5 }}>
                                        <CloseIcon fontSize="small" />
                                    </IconButton>
                                )}
                                {activeFilterCount > 0 && (
                                    <IconButton size="small" color="error" onClick={resetAllFilters} sx={{ mr: 0.5 }} title={t('races.filters.reset')}>
                                        <CloseIcon fontSize="small" />
                                    </IconButton>
                                )}
                                {activeFilterCount > 0 && (
                                    <Tooltip title={linkCopied ? t('common.copied') : t('common.copyLink')}>
                                        <IconButton
                                            size="small"
                                            sx={{ mr: 0.5 }}
                                            onClick={() => {
                                                navigator.clipboard.writeText(window.location.href).then(() => {
                                                    setLinkCopied(true);
                                                    if (linkCopiedTimer.current) clearTimeout(linkCopiedTimer.current);
                                                    linkCopiedTimer.current = setTimeout(() => setLinkCopied(false), 2000);
                                                }).catch(() => { /* clipboard write failed — leave UI in its pre-copy state */ });
                                            }}
                                        >
                                            {linkCopied
                                                ? <CheckIcon fontSize="small" color="success" />
                                                : <ContentCopyIcon fontSize="small" />}
                                        </IconButton>
                                    </Tooltip>
                                )}
                                {/* #1483: unlike the Copy-URL button above, this is NOT gated on
                                    activeFilterCount > 0 — copying the full unfiltered list is a
                                    valid use case too, so it only needs a non-empty result set. */}
                                {flattenedUpcoming.length > 0 && (
                                    <Tooltip title={listCopied ? t('common.listCopied') : t('common.copyList')}>
                                        <IconButton
                                            size="small"
                                            sx={{ mr: 0.5 }}
                                            onClick={() => {
                                                const heading = formatListHeading('events', t, window.location.hostname);
                                                const filterLines = formatActiveFiltersSummary(activeFilterLines, t);
                                                const rows = toCopyableEventRows(flattenedUpcoming, loc);
                                                const list = formatEventListForClipboard(rows, t, filterLines);
                                                const fullText = [heading, '', list, '', window.location.href].join('\n');
                                                navigator.clipboard.writeText(fullText).then(() => {
                                                    setListCopied(true);
                                                    if (listCopiedTimer.current) clearTimeout(listCopiedTimer.current);
                                                    listCopiedTimer.current = setTimeout(() => setListCopied(false), 2000);
                                                }).catch(() => { /* clipboard write failed — leave UI in its pre-copy state */ });
                                            }}
                                        >
                                            {listCopied
                                                ? <CheckIcon fontSize="small" color="success" />
                                                : <FormatListBulletedIcon fontSize="small" />}
                                        </IconButton>
                                    </Tooltip>
                                )}
                                <Button
                                    size="small"
                                    variant={showFilters || activeFilterCount > 0 ? 'contained' : 'outlined'}
                                    color={activeFilterCount > 0 ? 'primary' : 'inherit'}
                                    onClick={() => setShowFilters(v => !v)}
                                    startIcon={<FilterListIcon fontSize="small" />}
                                    sx={{ textTransform: 'none', borderRadius: 4, px: 1.5, py: 0.5, fontSize: '0.8rem', whiteSpace: 'nowrap' }}
                                >
                                    {activeFilterCount > 0
                                        ? t('races.filters.activeCount', { count: activeFilterCount })
                                        : t('races.filters.title')}
                                </Button>
                            </InputAdornment>
                        ),
                    }}
                />

                {/* #985: escape hatch for the future-only search default — only shown while a
                    search is active and broadening would actually surface something. */}
                {search && !includeAllEvents && hasMoreEventsIncludingPast && (
                    <Box sx={{ mb: 1.5 }}>
                        <Button
                            size="small"
                            variant="outlined"
                            startIcon={<HistoryIcon fontSize="small" />}
                            onClick={() => setIncludeAllEvents(true)}
                            sx={{ textTransform: 'none', fontSize: '0.8rem', borderRadius: '16px' }}
                        >
                            {t('races.showAllEventsFor', { query: search })}
                        </Button>
                    </Box>
                )}

                {/* Filter panel */}
                <Collapse in={showFilters}>
                    <Box sx={{ mb: 2, p: 2, bgcolor: 'background.paper', borderRadius: '12px', border: '1px solid', borderColor: 'divider' }}>
                        <Typography variant="subtitle2" gutterBottom fontWeight="bold">
                            {t('filters.advancedFilters')}
                        </Typography>

                        {/* Location — #2015: tree-derived, depth-indented options; a parent selection
                            expands to itself + descendants via handleLocationSelect, matching
                            TrailList.tsx's location filter.
                            #2019: the control renders unconditionally now (it used to be gated on
                            locationMenuItems.length > 0, which left it absent from the DOM — not just
                            disabled — until the tree resolved). A disabled TextField shell fills the
                            same slot while the tree loads, so the panel's height doesn't jump once it
                            resolves. */}
                        <Box sx={{ mb: 1.5 }}>
                            {locationTreeLoading ? (
                                <TextField
                                    size="small"
                                    disabled
                                    label={t('trail.location')}
                                    placeholder={t('races.filters.allLocations', 'All locations')}
                                />
                            ) : (
                                <Autocomplete
                                    multiple
                                    size="small"
                                    options={locationMenuItems}
                                    getOptionLabel={opt => loc(opt.name, opt.nameEn) ?? opt.name}
                                    isOptionEqualToValue={(opt, val) => opt.slug === val.slug}
                                    value={selectedLocationItems}
                                    onChange={(_, value) => handleLocationSelect(value)}
                                    renderOption={(props, opt) => (
                                        <li {...props} key={opt.slug} style={{ paddingLeft: opt.depth > 0 ? (opt.depth * 16 + 8) : undefined }}>
                                            {opt.depth > 0 && <Box component="span" sx={{ color: 'text.secondary', mr: 0.5 }}>↳</Box>}
                                            {loc(opt.name, opt.nameEn) ?? opt.name}
                                        </li>
                                    )}
                                    renderInput={params => (
                                        <TextField {...params} label={t('trail.location')} placeholder={selectedLocationItems.length === 0 ? t('races.filters.allLocations', 'All locations') : undefined} />
                                    )}
                                    renderTags={(value, getTagProps) =>
                                        value.map((opt, index) => (
                                            <Chip {...getTagProps({ index })} key={opt.slug} label={loc(opt.name, opt.nameEn) ?? opt.name} size="small" />
                                        ))
                                    }
                                />
                            )}
                        </Box>

                        {/* Activity type */}
                        {filterOptions.activityTypes.length > 0 && (
                            <Box sx={{ mb: 1.5 }}>
                                <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.activityType')}</Typography>
                                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                    {filterOptions.activityTypes.map(type => {
                                        const selected = filters.activityTypes.includes(type);
                                        return (
                                            <Chip
                                                key={type}
                                                icon={ACTIVITY_ICONS[type] as React.ReactElement | undefined}
                                                label={t(`races.activityTypes.${type}`, type)}
                                                size="small"
                                                variant={selected ? 'filled' : 'outlined'}
                                                color={selected ? 'primary' : 'default'}
                                                onClick={() => setFilters(f => ({
                                                    ...f,
                                                    activityTypes: selected ? f.activityTypes.filter(x => x !== type) : [...f.activityTypes, type],
                                                }))}
                                                sx={FILTER_CHIP_SX}
                                            />
                                        );
                                    })}
                                </Box>
                            </Box>
                        )}

                        {/* Race distance */}
                        <Box sx={{ mb: 1.5 }}>
                            <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.raceDistance', 'Race distance')}</Typography>
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                {distanceBucketOptions.map(({ key, label }) => {
                                    const selected = filters.distanceBuckets.includes(key);
                                    return (
                                        <Chip
                                            key={key}
                                            label={label}
                                            size="small"
                                            variant={selected ? 'filled' : 'outlined'}
                                            color={selected ? 'primary' : 'default'}
                                            onClick={() => setFilters(f => ({
                                                ...f,
                                                distanceBuckets: selected
                                                    ? f.distanceBuckets.filter(b => b !== key)
                                                    : [...f.distanceBuckets, key],
                                            }))}
                                            sx={FILTER_CHIP_SX}
                                        />
                                    );
                                })}
                            </Box>
                        </Box>

                        {/* Month */}
                        <Box sx={{ mb: 1.5 }}>
                            <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.month', 'Month')}</Typography>
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                <Chip
                                    label={t('races.filters.allMonths', 'All')}
                                    size="small"
                                    variant={filters.months.length === 0 ? 'filled' : 'outlined'}
                                    color={filters.months.length === 0 ? 'primary' : 'default'}
                                    onClick={() => setFilters(f => ({ ...f, months: [] }))}
                                    sx={{ ...FILTER_CHIP_SX, fontWeight: 600 }}
                                />
                                {(t('races.months', { returnObjects: true }) as string[]).map((name, idx) => {
                                    const selected = filters.months.includes(idx);
                                    return (
                                        <Chip
                                            key={idx}
                                            label={name.slice(0, 3)}
                                            size="small"
                                            variant={selected ? 'filled' : 'outlined'}
                                            color={selected ? 'primary' : 'default'}
                                            onClick={() => toggleMonth(idx)}
                                            sx={FILTER_CHIP_SX}
                                        />
                                    );
                                })}
                            </Box>
                        </Box>

                        {/* Week */}
                        <Box sx={{ mb: 1.5 }}>
                            <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.week', 'Week')}</Typography>
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                <Chip
                                    label={t('races.filters.thisWeek', 'This week')}
                                    size="small"
                                    variant={filters.thisWeekOnly ? 'filled' : 'outlined'}
                                    color={filters.thisWeekOnly ? 'primary' : 'default'}
                                    onClick={() => setFilters(f => ({ ...f, thisWeekOnly: !f.thisWeekOnly, nextWeekOnly: false }))}
                                    sx={FILTER_CHIP_SX}
                                />
                                <Chip
                                    label={t('races.filters.nextWeek', 'Next week')}
                                    size="small"
                                    variant={filters.nextWeekOnly ? 'filled' : 'outlined'}
                                    color={filters.nextWeekOnly ? 'primary' : 'default'}
                                    onClick={() => setFilters(f => ({ ...f, nextWeekOnly: !f.nextWeekOnly, thisWeekOnly: false }))}
                                    sx={FILTER_CHIP_SX}
                                />
                            </Box>
                        </Box>

                        {/* ITRA points */}
                        <Box sx={{ mb: 1.5 }}>
                            <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.itraPoints')}</Typography>
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                <Chip
                                    label="ITRA"
                                    size="small"
                                    variant={filters.itraAny ? 'filled' : 'outlined'}
                                    color={filters.itraAny ? 'warning' : 'default'}
                                    onClick={() => setFilters(f => ({ ...f, itraAny: !f.itraAny, itraPoints: [] }))}
                                    sx={{ ...FILTER_CHIP_SX, fontWeight: 600 }}
                                />
                                {[0, 1, 2, 3, 4, 5].map(pts => {
                                    const selected = !filters.itraAny && filters.itraPoints.includes(pts);
                                    return (
                                        <Chip
                                            key={pts}
                                            label={`ITRA ${pts}`}
                                            size="small"
                                            variant={selected ? 'filled' : 'outlined'}
                                            color={selected ? 'warning' : 'default'}
                                            onClick={() => setFilters(f => ({
                                                ...f,
                                                itraAny: false,
                                                itraPoints: f.itraPoints.includes(pts)
                                                    ? f.itraPoints.filter(x => x !== pts)
                                                    : [...f.itraPoints, pts],
                                            }))}
                                            sx={FILTER_CHIP_SX}
                                        />
                                    );
                                })}
                            </Box>
                        </Box>

                        {/* Championships + Certifications — side by side */}
                        {(filterOptions.championships.length > 0 || filterOptions.certifications.length > 0) && (
                            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', mb: 1.5 }}>
                                {filterOptions.championships.length > 0 && (
                                    <Box sx={{ flex: 1, minWidth: 140 }}>
                                        <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.championships')}</Typography>
                                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                            {filterOptions.championships.map(ch => {
                                                const selected = filters.championships.includes(ch);
                                                return (
                                                    <Chip
                                                        key={ch}
                                                        label={ch}
                                                        size="small"
                                                        variant={selected ? 'filled' : 'outlined'}
                                                        color={selected ? 'primary' : 'default'}
                                                        onClick={() => setFilters(f => ({
                                                            ...f,
                                                            championships: selected ? f.championships.filter(x => x !== ch) : [...f.championships, ch],
                                                        }))}
                                                        sx={FILTER_CHIP_SX}
                                                    />
                                                );
                                            })}
                                        </Box>
                                    </Box>
                                )}
                                {filterOptions.certifications.length > 0 && (
                                    <Box sx={{ flex: 1, minWidth: 140 }}>
                                        <Typography variant="caption" color="text.secondary" fontWeight={600}>{t('races.filters.certifications')}</Typography>
                                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
                                            {filterOptions.certifications.map(cert => {
                                                const selected = filters.certifications.includes(cert);
                                                return (
                                                    <Chip
                                                        key={cert}
                                                        label={cert}
                                                        size="small"
                                                        variant={selected ? 'filled' : 'outlined'}
                                                        color={selected ? 'secondary' : 'default'}
                                                        onClick={() => setFilters(f => ({
                                                            ...f,
                                                            certifications: selected ? f.certifications.filter(x => x !== cert) : [...f.certifications, cert],
                                                        }))}
                                                        sx={FILTER_CHIP_SX}
                                                    />
                                                );
                                            })}
                                        </Box>
                                    </Box>
                                )}
                            </Box>
                        )}

                        {/* #1951: Tags — client-derived from loaded events, mirrors TrailList.tsx's tag Chip section */}
                        {availableTags.length > 0 && (
                            <Box sx={{ mb: 1.5 }}>
                                <Typography variant="caption" color="text.secondary" fontWeight={600} sx={{ mb: 0.75, display: 'block' }}>{t('filters.tags')}</Typography>
                                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                                    {availableTags.map(tag => {
                                        const selected = filters.selectedTags.includes(tag.slug);
                                        return (
                                            <Chip
                                                key={tag.slug}
                                                label={loc(tag.name, tag.nameEn) ?? tag.name}
                                                size="small"
                                                onClick={() => setFilters(f => ({
                                                    ...f,
                                                    selectedTags: selected
                                                        ? f.selectedTags.filter(s => s !== tag.slug)
                                                        : [...f.selectedTags, tag.slug],
                                                }))}
                                                sx={{
                                                    ...FILTER_CHIP_SX,
                                                    backgroundColor: selected ? (tag.color || 'primary.main') : undefined,
                                                    color: selected ? theme.palette.getContrastText(tag.color || theme.palette.primary.main) : undefined,
                                                    borderColor: tag.color || undefined,
                                                }}
                                                variant={selected ? 'filled' : 'outlined'}
                                            />
                                        );
                                    })}
                                </Box>
                            </Box>
                        )}

                        {/* Checkboxes: Favorites · Weekend · Mountain race · Confirmed date only · Open for registration */}
                        <Box sx={{ mb: 1.5 }}>
                            <Stack direction="row" flexWrap="wrap" sx={{ gap: 0, mx: -1 }}>
                                <FormControlLabel
                                    sx={{ mx: 1 }}
                                    control={
                                        <Checkbox
                                            size="small"
                                            checked={filters.favoritesOnly}
                                            onChange={e => setFilters(f => ({ ...f, favoritesOnly: e.target.checked }))}
                                            icon={<StarBorderIcon fontSize="small" />}
                                            checkedIcon={<StarIcon fontSize="small" sx={{ color: 'warning.main' }} />}
                                        />
                                    }
                                    label={<Typography variant="body2">{t('races.filters.favoritesOnly')}</Typography>}
                                />
                                <FormControlLabel
                                    sx={{ mx: 1 }}
                                    control={
                                        <Checkbox
                                            size="small"
                                            checked={filters.weekendOnly}
                                            onChange={e => setFilters(f => ({ ...f, weekendOnly: e.target.checked }))}
                                        />
                                    }
                                    label={<Typography variant="body2">{t('races.filters.weekendOnly')}</Typography>}
                                />
                                <FormControlLabel
                                    sx={{ mx: 1 }}
                                    control={
                                        <Checkbox
                                            size="small"
                                            checked={filters.mountainRaceOnly}
                                            onChange={e => setFilters(f => ({ ...f, mountainRaceOnly: e.target.checked }))}
                                        />
                                    }
                                    label={<Typography variant="body2">⛰ {t('races.mountainRace', 'Mountain race')}</Typography>}
                                />
                                <FormControlLabel
                                    sx={{ mx: 1 }}
                                    control={
                                        <Checkbox
                                            size="small"
                                            checked={filters.confirmedDateOnly}
                                            onChange={e => setFilters(f => ({ ...f, confirmedDateOnly: e.target.checked }))}
                                        />
                                    }
                                    label={<Typography variant="body2">{t('races.filters.confirmedDateOnly')}</Typography>}
                                />
                                <FormControlLabel
                                    sx={{ mx: 1 }}
                                    control={
                                        <Checkbox
                                            size="small"
                                            checked={filters.openForRegistrationOnly}
                                            onChange={e => setFilters(f => ({ ...f, openForRegistrationOnly: e.target.checked }))}
                                        />
                                    }
                                    label={<Typography variant="body2">{t('races.filters.openForRegistration')}</Typography>}
                                />
                            </Stack>
                        </Box>

                        <Divider sx={{ my: 1 }} />

                        {/* Footer: Reset + Close */}
                        <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                            {activeFilterCount > 0 && (
                                <Button size="small" onClick={resetAllFilters}>
                                    {t('races.filters.reset')}
                                </Button>
                            )}
                            <Button size="small" variant="outlined" onClick={() => setShowFilters(false)}>
                                {t('filters.closeFilters')}
                            </Button>
                        </Box>
                    </Box>
                </Collapse>

                {/* Quick-filter pills — hidden on mobile, use Filters button instead */}
                <Box sx={{ display: { xs: 'none', sm: 'flex' }, flexWrap: 'wrap', gap: 0.75, mb: 1.5 }}>
                    {pillMeta.hasTrailRun && (
                        <Chip
                            icon={<LandscapeIcon fontSize="small" />}
                            label={t('races.activityTypes.TrailRunning', 'Trail Run')}
                            size="small"
                            variant={filters.activityTypes.includes('TrailRunning') ? 'filled' : 'outlined'}
                            color={filters.activityTypes.includes('TrailRunning') ? 'primary' : 'default'}
                            onClick={() => toggleActivity('TrailRunning')}
                        />
                    )}
                    {pillMeta.hasRun && (
                        <Chip
                            icon={<DirectionsRunIcon fontSize="small" />}
                            label={t('races.activityTypes.Running', 'Run')}
                            size="small"
                            variant={filters.activityTypes.includes('Running') ? 'filled' : 'outlined'}
                            color={filters.activityTypes.includes('Running') ? 'primary' : 'default'}
                            onClick={() => toggleActivity('Running')}
                        />
                    )}
                    {pillMeta.hasItra && (
                        <Chip
                            label="ITRA"
                            size="small"
                            variant={filters.itraAny ? 'filled' : 'outlined'}
                            color={filters.itraAny ? 'warning' : 'default'}
                            onClick={() => setFilters(f => ({ ...f, itraAny: !f.itraAny, itraPoints: [] }))}
                            sx={{ fontWeight: 600 }}
                        />
                    )}
                    <Chip
                        label={t('races.filters.weekendOnly')}
                        size="small"
                        variant={filters.weekendOnly ? 'filled' : 'outlined'}
                        color={filters.weekendOnly ? 'secondary' : 'default'}
                        onClick={() => setFilters(f => ({ ...f, weekendOnly: !f.weekendOnly }))}
                    />
                    {Array.from({ length: 12 }, (_, idx) => idx)
                        .filter(idx => monthsWithEvents.has(idx))
                        .map(idx => (
                            <Chip
                                key={idx}
                                label={monthNames[idx].slice(0, 3)}
                                size="small"
                                variant={filters.months.includes(idx) ? 'filled' : 'outlined'}
                                color={filters.months.includes(idx) ? 'primary' : 'default'}
                                onClick={() => toggleMonth(idx)}
                            />
                        ))
                    }
                </Box>

                {/* View toggle + result count */}
                <Box mb={2} display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
                    <Typography variant="h5" fontWeight="bold">
                        {t('nav.events')}
                        <Typography component="span" variant="subtitle1" color="text.secondary" sx={{ ml: 1, fontWeight: 'normal' }}>
                            ({filtered.length})
                        </Typography>
                    </Typography>
                    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                        {viewMode === 'list' && (
                            <Select
                                value={sortBy}
                                onChange={(e) => handleSortChange(e.target.value as 'date' | 'distance' | 'name')}
                                size="small"
                                variant="outlined"
                                startAdornment={locationLoading ? <CircularProgress size={14} sx={{ mr: 0.5 }} /> : <SortIcon fontSize="small" sx={{ mr: 0.5, color: 'text.secondary' }} />}
                                sx={{ minWidth: 140, fontSize: '0.85rem' }}
                            >
                                <MenuItem value="date">{t('sort.date')}</MenuItem>
                                <MenuItem value="name">{t('sort.name')}</MenuItem>
                                <MenuItem value="distance" disabled={locationDenied || !navigator.geolocation}>
                                    {locationDenied ? t('races.nearMe.denied') : t('sort.distance')}
                                </MenuItem>
                            </Select>
                        )}
                        <Button
                            size="small"
                            variant="outlined"
                            startIcon={<HistoryIcon fontSize="small" />}
                            onClick={() => navigate('/editions/history')}
                            sx={{ whiteSpace: 'nowrap', fontSize: '0.75rem', minWidth: 0 }}
                        >
                            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                                {t('races.editionsHistory.title', 'Past events')}
                            </Box>
                        </Button>
                        <ToggleButtonGroup
                            value={viewMode}
                            exclusive
                            onChange={(_, value) => { if (value) setViewMode(value as ViewMode); }}
                            size="small"
                            aria-label={t('home.viewMode')}
                        >
                            <Tooltip title={t('home.listView')}>
                                <ToggleButton value="list" aria-label={t('home.listView')}>
                                    <ListIcon fontSize="small" />
                                </ToggleButton>
                            </Tooltip>
                            <Tooltip title={t('home.mapView')}>
                                <ToggleButton value="map" aria-label={t('home.mapView')}>
                                    <PlaceOutlinedIcon fontSize="small" />
                                </ToggleButton>
                            </Tooltip>
                            <Tooltip title={t('home.tableView')}>
                                <ToggleButton value="table" aria-label={t('home.tableView')}>
                                    <TableChartIcon fontSize="small" />
                                </ToggleButton>
                            </Tooltip>
                        </ToggleButtonGroup>
                        <Tooltip title={t('calendar.title')}>
                            <IconButton size="small" onClick={() => navigate('/events/calendar')}>
                                <CalendarMonthIcon fontSize="small" />
                            </IconButton>
                        </Tooltip>
                    </Stack>
                </Box>
                {/* Views */}
                {viewMode === 'list' ? (
                    filtered.length === 0 ? (
                        <Box sx={{ textAlign: 'center', py: 8 }}>
                            <EmojiEventsIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
                            <Typography variant="h6" color="text.secondary">
                                {activeFilterCount > 0 ? t('races.filters.noResults') : search ? t('races.noResults') : t('races.empty')}
                            </Typography>
                            {activeFilterCount > 0 && (
                                <Button size="small" sx={{ mt: 1 }} onClick={resetAllFilters}>
                                    {t('races.filters.reset')}
                                </Button>
                            )}
                        </Box>
                    ) : (
                        <>
                            {justRaced.length > 0 && (
                                <Box sx={{ mb: 3 }}>
                                    <Typography variant="h6" fontWeight={700} sx={{ mb: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
                                        🏁 {t('races.justRacedSection', { defaultValue: 'Recently completed' })}
                                    </Typography>
                                    <Stack spacing={1.5}>
                                        {justRaced.map(comp => {
                                            // #1244: a Series event in this section may be here because its whole
                                            // season edition recently completed (recentRace null — comp's own
                                            // name/displayDate are the season's), or because a single race within
                                            // a still-ongoing/upcoming season just finished (recentRace set — name
                                            // and date must point at that specific race, not the event/season).
                                            const recentRace = comp.recentlyCompletedSeriesRace;
                                            // #1249/#1286: when a single race within a still-ongoing season just
                                            // finished, the Results button gate (and the countdown chip) must
                                            // use that race's own days-until, not the edition-level one — the
                                            // edition itself hasn't finished. Extracted to eventUtils.ts so this
                                            // is unit-tested rather than inline JSX.
                                            const effectiveDaysUntil = getEffectiveDaysUntil(comp, new Date(nowMs));
                                            // #1305/#1312/#1317: distance/chip-row fallback branching — see
                                            // getRecentRaceDistanceDisplay in ticketStatus.ts for the reasoning
                                            // (now unit-tested there rather than inline here).
                                            const { groupedDistances, singleDistanceLabel, showDistanceChips } =
                                                getRecentRaceDistanceDisplay(recentRace, comp.distances);
                                            return (
                                            <SwipeableCard
                                                key={comp.id}
                                                onSwipeRight={() => {
                                                    toggleFavoriteEvent(comp.slug);
                                                    if ('vibrate' in navigator) navigator.vibrate(10);
                                                }}
                                                rightActions={
                                                    <Box sx={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', bgcolor: isFavoriteEvent(comp.slug) ? 'warning.dark' : 'warning.main', color: 'white', gap: 0.5, fontSize: '0.7rem', fontWeight: 600 }}>
                                                        {isFavoriteEvent(comp.slug) ? <StarIcon sx={{ fontSize: 18 }} /> : <StarBorderIcon sx={{ fontSize: 18 }} />}
                                                        {isFavoriteEvent(comp.slug) ? t('races.removeFavorite') : t('races.addFavorite')}
                                                    </Box>
                                                }
                                                revealWidth={100}
                                            >
                                            <Card
                                                variant="outlined"
                                                sx={{
                                                    position: 'relative',
                                                    '@media (hover: hover)': { transition: 'transform 0.15s, box-shadow 0.15s', '&:hover': { transform: 'translateY(-2px)', boxShadow: theme.shadows[4] } },
                                                    borderLeft: `4px solid ${theme.palette.success.main}`,
                                                }}
                                            >
                                                <CardActionArea component={RouterLink} to={`/events/${comp.slug}`} onMouseEnter={() => prefetchEvent(comp.slug)}>
                                                    <CardContent sx={{ p: { xs: 1.5, sm: 2 }, pr: { xs: 6, sm: 6 } }}>
                                                        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' }, gap: { xs: 0.5, sm: 1 } }}>
                                                            <Box sx={{ minWidth: 0, width: '100%' }}>
                                                                <Typography variant="subtitle1" fontWeight={700} sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: { xs: 'normal', sm: 'nowrap' } }}>
                                                                    {recentRace
                                                                        ? `${loc(comp.name, comp.nameEn)} – ${loc(recentRace.raceName, recentRace.raceNameEn) ?? recentRace.raceName}`
                                                                        : loc(comp.name, comp.nameEn)}
                                                                </Typography>
                                                                {recentRace?.dateOfRace ? (
                                                                    <Typography variant="body2" color="text.secondary">
                                                                        {formatNextDate(recentRace.dateOfRace, t)}{singleDistanceLabel ? ` · ${singleDistanceLabel}` : ''}
                                                                    </Typography>
                                                                ) : (comp.displayDate ?? comp.nextEditionDate) && (
                                                                    <Typography variant="body2" color="text.secondary">
                                                                        {formatDateRange((comp.displayDate ?? comp.nextEditionDate)!, comp.endDisplayDate, t)}{singleDistanceLabel ? ` · ${singleDistanceLabel}` : ''}
                                                                    </Typography>
                                                                )}
                                                                {showDistanceChips && (
                                                                    <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: 0.5 }}>
                                                                        {groupedDistances.map((d, i) => (
                                                                            <Chip key={i} label={d.count > 1 ? `${d.count} × ${d.label}` : d.label} size="small" variant="outlined" color={getTicketStatusColor(d.ticketStatus)} />
                                                                        ))}
                                                                    </Stack>
                                                                )}
                                                                {comp.resultsUrl && (effectiveDaysUntil == null || effectiveDaysUntil < 0) && (
                                                                    <Button
                                                                        size="small"
                                                                        variant="outlined"
                                                                        color="success"
                                                                        href={comp.resultsUrl}
                                                                        target="_blank"
                                                                        rel="noopener noreferrer"
                                                                        endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
                                                                        onClick={(e) => e.stopPropagation()}
                                                                        sx={{ mt: 0.5, textTransform: 'none', fontSize: '0.75rem' }}
                                                                    >
                                                                        {t('races.results', 'Results')}
                                                                    </Button>
                                                                )}
                                                                {renderEventTagChips(comp.tags)}
                                                            </Box>
                                                                <Chip
                                                                label={getCountdownLabel(effectiveDaysUntil, t)}
                                                                color="success"
                                                                size="small"
                                                                sx={{ fontWeight: 700 }}
                                                            />
                                                        </Box>
                                                    </CardContent>
                                                </CardActionArea>
                                                <Tooltip title={isFavoriteEvent(comp.slug) ? t('races.removeFavorite') : t('races.addFavorite')}>
                                                    <IconButton
                                                        size="small"
                                                        onClick={(e) => { e.stopPropagation(); toggleFavoriteEvent(comp.slug); }}
                                                        sx={{ position: 'absolute', top: 6, right: 6, zIndex: 1, bgcolor: 'background.paper', '&:hover': { bgcolor: 'action.hover' } }}
                                                    >
                                                        {isFavoriteEvent(comp.slug) ? <StarIcon fontSize="small" color="warning" /> : <StarBorderIcon fontSize="small" />}
                                                    </IconButton>
                                                </Tooltip>
                                            </Card>
                                            </SwipeableCard>
                                            );
                                        })}
                                    </Stack>
                                </Box>
                            )}

                        <Stack spacing={2}>
                            {(() => {
                                let lastHolidayDate: string | null = null;
                                let lastYear: string | null = null;
                                return flattenedUpcoming.map((row, idx) => {
                                const rowDate = row.rowDate;
                                const rowYear = rowDate ? rowDate.slice(0, 4) : null;
                                // #1053: lastYear starts null, so it must be checked explicitly —
                                // otherwise the very first row (whatever year it happens to fall in)
                                // reads as a "transition" and wrongly shows the Year-begins divider.
                                const isYearTransition = rowYear !== null && lastYear !== null && rowYear !== lastYear;
                                const yearDivider = isYearTransition ? (() => {
                                    const newYearDate = `${rowYear}-01-01`;
                                    const newYearHolidays = getHolidays(newYearDate);
                                    const months = t('races.months', { returnObjects: true }) as string[];
                                    const showNewYearBanner = rowDate !== newYearDate && newYearHolidays.length > 0;
                                    const bannerText = showNewYearBanner
                                        ? '1. ' + months[0] + ' — ' + newYearHolidays.map(h => loc(h.name, h.nameEn) ?? h.name).join(' · ')
                                        : undefined;
                                    return (
                                        <NewYearSplitter
                                            key={`year-${rowYear}`}
                                            year={rowYear}
                                            label={t('races.newYear', { year: rowYear })}
                                            showBanner={showNewYearBanner}
                                            bannerText={bannerText}
                                        />
                                    );
                                })() : null;
                                if (rowYear) lastYear = rowYear;
                                const holidays = rowDate ? getHolidays(rowDate) : [];
                                const holidayBanner = holidays.length > 0 && rowDate !== lastHolidayDate ? (() => {
                                    lastHolidayDate = rowDate!;
                                    const d = new Date(rowDate! + 'T00:00:00');
                                    const months = t('races.months', { returnObjects: true }) as string[];
                                    const dateLabel = `${d.getDate()}. ${months[d.getMonth()]}`;
                                    return (
                                        <Box
                                            key={`holiday-${rowDate}`}
                                            sx={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 1,
                                                px: 1.5,
                                                py: 0.75,
                                                borderRadius: 1,
                                                bgcolor: alpha(theme.palette.warning.main, 0.12),
                                                mb: 1,
                                            }}
                                        >
                                            <CelebrationIcon sx={{ fontSize: 15, color: 'warning.dark' }} />
                                            <Typography variant="caption" fontWeight={700} sx={{ color: 'warning.dark' }}>
                                                {dateLabel} — {holidays.map(h => loc(h.name, h.nameEn) ?? h.name).join(' · ')}
                                            </Typography>
                                        </Box>
                                    );
                                })() : null;
                                if (row.kind === 'series-race') {
                                    const { event: comp, race } = row;
                                    const raceDaysUntil = getRowDaysUntil(row, new Date(nowMs));
                                    return (
                                        <Box key={`${comp.id}-${race.raceId}`}>
                                        {yearDivider}
                                        {holidayBanner}
                                        <SwipeableCard
                                            onSwipeRight={() => {
                                                toggleFavoriteEvent(comp.slug);
                                                if ('vibrate' in navigator) navigator.vibrate(10);
                                            }}
                                            rightActions={
                                                <Box sx={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', bgcolor: isFavoriteEvent(comp.slug) ? 'warning.dark' : 'warning.main', color: 'white', gap: 0.5, fontSize: '0.7rem', fontWeight: 600 }}>
                                                    {isFavoriteEvent(comp.slug) ? <StarIcon sx={{ fontSize: 18 }} /> : <StarBorderIcon sx={{ fontSize: 18 }} />}
                                                    {isFavoriteEvent(comp.slug) ? t('races.removeFavorite') : t('races.addFavorite')}
                                                </Box>
                                            }
                                            leftActions={
                                                <Box sx={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
                                                    {race.registrationUrl && !hasRaceStarted(race.dateOfRace, race.startTime, new Date(nowMs)) && isRegistrationRequiredForRace(race.ticketStatus) && (
                                                        <Box
                                                            component="a"
                                                            href={race.registrationUrl}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            onClick={(e: React.MouseEvent) => e.stopPropagation()}
                                                            sx={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', bgcolor: 'success.main', color: 'white', textDecoration: 'none', gap: 0.5, px: 1, fontSize: '0.7rem', fontWeight: 600 }}
                                                        >
                                                            <OpenInNewIcon sx={{ fontSize: 18 }} />
                                                            {t('races.register', 'Register')}
                                                        </Box>
                                                    )}
                                                    {race.dateOfRace && (
                                                        <Box
                                                            onClick={(e: React.MouseEvent) => {
                                                                e.stopPropagation();
                                                                downloadIcs({
                                                                    title: loc(race.raceName, race.raceNameEn) ?? race.raceName,
                                                                    date: race.dateOfRace!,
                                                                    location: comp.locationName ?? undefined,
                                                                    url: `${window.location.origin}/events/${comp.slug}`,
                                                                });
                                                            }}
                                                            sx={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', bgcolor: 'primary.main', color: 'white', cursor: 'pointer', gap: 0.5, px: 1, fontSize: '0.7rem', fontWeight: 600 }}
                                                        >
                                                            <EventAvailableIcon sx={{ fontSize: 18 }} />
                                                            {t('races.addToCalendar', 'Calendar')}
                                                        </Box>
                                                    )}
                                                </Box>
                                            }
                                            revealWidth={120}
                                        >
                                            <Card
                                                variant="outlined"
                                                sx={{
                                                    position: 'relative',
                                                    '@media (hover: hover)': { transition: 'transform 0.15s, box-shadow 0.15s', '&:hover': { transform: 'translateY(-2px)', boxShadow: theme.shadows[4] } },
                                                    ...(isEffectivelyCancelled(comp) && { opacity: 0.65 }),
                                                }}
                                            >
                                                <CardActionArea component={RouterLink} to={`/events/${comp.slug}`} onMouseEnter={() => prefetchEvent(comp.slug)}>
                                                    <CardContent sx={{ p: { xs: 1.5, sm: 2 }, pr: { xs: 6, sm: 6 } }}>
                                                        {/* Row 1: race name — full width, no chips/buttons */}
                                                        <Stack direction="row" alignItems="flex-start" gap={1}>
                                                            <ActivityIcons activityTypes={comp.activityTypes} activityType={comp.activityType} />
                                                            <Typography variant="subtitle1" fontWeight={700} sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'normal' }}>
                                                                {loc(race.raceName, race.raceNameEn) ?? race.raceName}
                                                            </Typography>
                                                        </Stack>
                                                        {/* Row 1b: series name — secondary line directly below, no bullet separator */}
                                                        <Typography variant="caption" color="text.secondary" sx={{ ...(isEffectivelyCancelled(comp) ? { textDecoration: 'line-through' } : {}) }}>
                                                            {loc(comp.name, comp.nameEn)}
                                                        </Typography>
                                                        {/* Row 2: type("Series")/status chips + action buttons — xs: column / sm: row */}
                                                        <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between" gap={0.5} sx={{ mt: 0.5 }}>
                                                            <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap">
                                                                <Chip label={t('races.eventTypes.Series', 'Series')} size="small" color={getEventTypeColor('Series')} variant="outlined" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                                {isEffectivelyCancelled(comp) && (
                                                                    <Chip label={t('races.statusCancelled')} size="small" color="error" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                                )}
                                                                {!isEffectivelyCancelled(comp) && isEffectivelyUnconfirmed(comp) && (
                                                                    <Chip label={t('races.statusUpcoming')} size="small" color="info" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                                )}
                                                            </Stack>
                                                            {(race.registrationUrl || comp.organizerWebsite || comp.resultsUrl || (comp.galleries?.length ?? 0) > 0 || comp.youtubeUrl) && (
                                                                <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap" justifyContent="flex-end">
                                                                    {race.registrationUrl && !hasRaceStarted(race.dateOfRace, race.startTime, new Date(nowMs)) && isRegistrationRequiredForRace(race.ticketStatus) && (
                                                                        <Button size="small" variant="contained" href={race.registrationUrl} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                            {t('races.register', 'Register')}
                                                                        </Button>
                                                                    )}
                                                                    {comp.organizerWebsite && (
                                                                        <Button size="small" variant="outlined" href={comp.organizerWebsite} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                            {t('races.organizerSite')}
                                                                        </Button>
                                                                    )}
                                                                    {comp.resultsUrl && (comp.daysUntil == null || comp.daysUntil < 0) && (
                                                                        <Button size="small" variant="outlined" href={comp.resultsUrl} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                            {t('races.results', 'Results')}
                                                                        </Button>
                                                                    )}
                                                                    <GalleryCompact galleries={comp.galleries} variant="button" />
                                                                    {comp.youtubeUrl && (
                                                                        <Button size="small" variant="outlined" href={comp.youtubeUrl} target="_blank" rel="noopener noreferrer" startIcon={<VideocamIcon sx={{ fontSize: 14 }} color="error" />} endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                            360°
                                                                        </Button>
                                                                    )}
                                                                </Stack>
                                                            )}
                                                        </Stack>
                                                        {/* Row 3: date + countdown */}
                                                        {race.dateOfRace && (
                                                            <Stack direction="row" alignItems="center" gap={0.5} sx={{ mt: 0.5 }} flexWrap="wrap">
                                                                <EventDateBadge dateStr={race.dateOfRace} />
                                                                <CalendarMonthIcon sx={{ fontSize: 13, color: 'text.secondary' }} />
                                                                <Typography variant="body2" color="text.secondary" noWrap>{formatNextDate(race.dateOfRace, t)}</Typography>
                                                                {raceDaysUntil != null && (
                                                                    <Chip label={getCountdownLabel(raceDaysUntil, t)} color={getCountdownColor(raceDaysUntil)} size="small" sx={{ fontWeight: 700 }} />
                                                                )}
                                                            </Stack>
                                                        )}
                                                        {/* Announcement */}
                                                        {(comp.alertMessage || comp.alertMessageEn) && (
                                                            <Alert severity={(comp.alertSeverity as 'info' | 'success' | 'warning' | 'error') ?? 'info'} sx={{ mt: 0.75, borderRadius: 1.5, py: 0, alignItems: 'center', '& .MuiAlert-message': { py: 0.5 } }}>
                                                                <Typography variant="body2">{loc(comp.alertMessage, comp.alertMessageEn)}</Typography>
                                                            </Alert>
                                                        )}
                                                        {/* Row 4: location · km away */}
                                                        {(comp.locationName || (userLocation && comp.gpxPointLat != null)) && (
                                                            <Stack direction="row" alignItems="center" gap={0.5} sx={{ mt: 0.5 }} flexWrap="wrap">
                                                                {comp.locationName && (
                                                                    <>
                                                                        <LocationOnIcon sx={{ fontSize: 13, color: 'text.secondary' }} />
                                                                        <Typography variant="body2" color="text.secondary" noWrap>{comp.locationName}</Typography>
                                                                    </>
                                                                )}
                                                                {userLocation && comp.gpxPointLat != null && comp.gpxPointLng != null && (
                                                                    <>
                                                                        {comp.locationName && <FiberManualRecordIcon sx={{ fontSize: 5, color: 'text.disabled' }} />}
                                                                        <NearMeIcon sx={{ fontSize: 13, color: 'primary.main' }} />
                                                                        <Typography variant="body2" color="primary.main" fontWeight={500} noWrap>
                                                                            {formatDistanceKm(haversineKm(userLocation.lat, userLocation.lng, comp.gpxPointLat, comp.gpxPointLng))}
                                                                        </Typography>
                                                                    </>
                                                                )}
                                                            </Stack>
                                                        )}
                                                        {/* Distance chip */}
                                                        {race.distanceLabel && (
                                                            <Box sx={{ mt: 0.75 }}>
                                                                <Chip label={race.distanceLabel} size="small" variant="outlined" color={getTicketStatusColor(race.ticketStatus)} />
                                                            </Box>
                                                        )}
                                                        {/* Tags */}
                                                        {renderEventTagChips(comp.tags)}
                                                        <Typography variant="caption" color="primary" sx={{ mt: 0.75, display: 'block', fontWeight: 500, textAlign: 'right' }}>
                                                            {t('common.viewDetails')} →
                                                        </Typography>
                                                    </CardContent>
                                                </CardActionArea>
                                                <Tooltip title={isFavoriteEvent(comp.slug) ? t('races.removeFavorite') : t('races.addFavorite')}>
                                                    <IconButton
                                                        size="small"
                                                        onClick={(e) => { e.stopPropagation(); toggleFavoriteEvent(comp.slug); }}
                                                        sx={{ position: 'absolute', top: 6, right: 6, zIndex: 1, bgcolor: 'background.paper', '&:hover': { bgcolor: 'action.hover' } }}
                                                    >
                                                        {isFavoriteEvent(comp.slug) ? <StarIcon fontSize="small" color="warning" /> : <StarBorderIcon fontSize="small" />}
                                                    </IconButton>
                                                </Tooltip>
                                            </Card>
                                        </SwipeableCard>
                                        </Box>
                                    );
                                }
                                const comp = row.event;
                                return (
                                <Box key={comp.id}>
                                {holidayBanner}
                                <SwipeableCard
                                    peek={idx === 0 && showSwipeHint}
                                    onSwipeRight={() => {
                                        toggleFavoriteEvent(comp.slug);
                                        if ('vibrate' in navigator) navigator.vibrate(10);
                                    }}
                                    rightActions={
                                        <Box
                                            sx={{
                                                width: '100%',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                bgcolor: isFavoriteEvent(comp.slug) ? 'warning.dark' : 'warning.main',
                                                color: 'white',
                                                gap: 0.5,
                                                fontSize: '0.7rem',
                                                fontWeight: 600,
                                            }}
                                        >
                                            {isFavoriteEvent(comp.slug)
                                                ? <StarIcon sx={{ fontSize: 18 }} />
                                                : <StarBorderIcon sx={{ fontSize: 18 }} />
                                            }
                                            {isFavoriteEvent(comp.slug)
                                                ? t('races.removeFavorite')
                                                : t('races.addFavorite')
                                            }
                                        </Box>
                                    }
                                    leftActions={
                                        <Box sx={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
                                            {/* #1926 (review round 4): the opens-box's gate is isAllUnavailableForRegistration(distances)
                                                — same as round 2 — but deliberately does NOT require comp.registrationUrl, unlike the
                                                register box below. Two reasons that must both hold: (a) an org can set a NotStarted
                                                edition's opening date before publishing the registration link itself (round 3's bug);
                                                (b) a Series race can have its own RegistrationOpensMinutesBeforeRace window already open
                                                (EditionStatusHelpers.cs:103-126) even while the edition-level registrationStatus is still
                                                NotStarted — that race's distances entry won't read as unavailable, so
                                                isAllUnavailableForRegistration is false and this box correctly stays out of the way of
                                                that race's own working register box (round 3's unconditional top branch broke this). */}
                                            {isAllUnavailableForRegistration(comp.distances) && comp.registrationStatus === 'NotStarted' && comp.registrationOpens ? (
                                                <Box
                                                    sx={{
                                                        flex: 1,
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        bgcolor: 'info.main',
                                                        color: 'white',
                                                        textAlign: 'center',
                                                        gap: 0.5,
                                                        px: 1,
                                                        fontSize: '0.6rem',
                                                        fontWeight: 600,
                                                    }}
                                                >
                                                    {t('races.registrationOpensOn', { date: formatNextDate(comp.registrationOpens.slice(0, 10), t) })}
                                                </Box>
                                            ) : comp.registrationUrl && comp.daysUntil != null && comp.daysUntil >= 0 && !isAllUnavailableForRegistration(comp.distances) && isRegistrationRequired(comp.registrationStatus) ? (
                                                <Box
                                                    component="a"
                                                    href={comp.registrationUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    onClick={(e: React.MouseEvent) => e.stopPropagation()}
                                                    sx={{
                                                        flex: 1,
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        bgcolor: 'success.main',
                                                        color: 'white',
                                                        textDecoration: 'none',
                                                        gap: 0.5,
                                                        px: 1,
                                                        fontSize: '0.7rem',
                                                        fontWeight: 600,
                                                    }}
                                                >
                                                    <OpenInNewIcon sx={{ fontSize: 18 }} />
                                                    {t('races.register', 'Register')}
                                                </Box>
                                            ) : null}
                                            {(comp.displayDate ?? comp.nextEditionDate) && (
                                                <Box
                                                    onClick={(e: React.MouseEvent) => {
                                                        e.stopPropagation();
                                                        downloadIcs({
                                                            title: loc(comp.name, comp.nameEn) ?? comp.name,
                                                            date: (comp.displayDate ?? comp.nextEditionDate)!,
                                                            endDate: comp.endDisplayDate ?? undefined,
                                                            location: comp.locationName ?? undefined,
                                                            url: `${window.location.origin}/events/${comp.slug}`,
                                                        });
                                                    }}
                                                    sx={{
                                                        flex: 1,
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        bgcolor: 'primary.main',
                                                        color: 'white',
                                                        cursor: 'pointer',
                                                        gap: 0.5,
                                                        px: 1,
                                                        fontSize: '0.7rem',
                                                        fontWeight: 600,
                                                    }}
                                                >
                                                    <EventAvailableIcon sx={{ fontSize: 18 }} />
                                                    {t('races.addToCalendar', 'Calendar')}
                                                </Box>
                                            )}
                                            <Box
                                                onClick={(e: React.MouseEvent) => {
                                                    e.stopPropagation();
                                                    setShareEventSlug(comp.slug);
                                                }}
                                                sx={{
                                                    flex: 1,
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    bgcolor: 'info.main',
                                                    color: 'white',
                                                    cursor: 'pointer',
                                                    gap: 0.5,
                                                    px: 1,
                                                    fontSize: '0.7rem',
                                                    fontWeight: 600,
                                                }}
                                            >
                                                <ShareIcon sx={{ fontSize: 18 }} />
                                                {t('trailCard.share')}
                                            </Box>
                                        </Box>
                                    }
                                    revealWidth={168}
                                >
                                <Card
                                    variant="outlined"
                                    sx={{
                                        position: 'relative',
                                        '@media (hover: hover)': { transition: 'transform 0.15s, box-shadow 0.15s', '&:hover': { transform: 'translateY(-2px)', boxShadow: theme.shadows[4] } },
                                        ...(comp.type === 'Advertisement' && { bgcolor: 'rgba(255, 193, 7, 0.08)' }),
                                        ...(isEffectivelyCancelled(comp) && { opacity: 0.65 }),
                                    }}
                                >
                                    <CardActionArea component={RouterLink} to={`/events/${comp.slug}`} onMouseEnter={() => prefetchEvent(comp.slug)}>
                                        <CardContent sx={{ p: { xs: 1.5, sm: 2 }, pr: { xs: 6, sm: 6 } }}>
                                            {/* Row 1: name — full width, no chips/buttons */}
                                            <Stack direction="row" alignItems="flex-start" gap={1}>
                                                <ActivityIcons activityTypes={comp.activityTypes} activityType={comp.activityType} />
                                                <Typography variant="subtitle1" fontWeight={700} sx={{ minWidth: 0, ...(isEffectivelyCancelled(comp) ? { textDecoration: 'line-through' } : {}), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'normal' }}>
                                                    {loc(comp.name, comp.nameEn)}
                                                </Typography>
                                            </Stack>
                                            {/* Row 2: type/status chips + action buttons — xs: column / sm: row */}
                                            <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between" gap={0.5} sx={{ mt: 0.5 }}>
                                                <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap">
                                                    {comp.type !== 'Advertisement' && (
                                                        <Chip label={t(`races.eventTypes.${comp.type}`, comp.type)} size="small" color={getEventTypeColor(comp.type)} variant="outlined" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                    )}
                                                    {comp.type === 'Advertisement' && (
                                                        <Chip label={t('races.eventTypes.Advertisement', 'Sponsored')} size="small" color="warning" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                    )}
                                                    {isEffectivelyCancelled(comp) && (
                                                        <Chip label={t('races.statusCancelled')} size="small" color="error" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                    )}
                                                    {!isEffectivelyCancelled(comp) && isEffectivelyUnconfirmed(comp) && (
                                                        <Chip label={t('races.statusUpcoming')} size="small" color="info" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                    )}
                                                </Stack>
                                                {(comp.registrationUrl || comp.organizerWebsite || comp.resultsUrl || (comp.galleries?.length ?? 0) > 0 || comp.youtubeUrl || (isAllUnavailableForRegistration(comp.distances) && comp.registrationStatus === 'NotStarted' && comp.registrationOpens)) && (
                                                    <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap" justifyContent="flex-end">
                                                        {/* #1926 (review round 4): the opens-chip's gate is isAllUnavailableForRegistration(distances)
                                                            — same as round 2 — but deliberately does NOT require comp.registrationUrl,
                                                            unlike the Register button below. Two reasons that must both hold: (a) an org
                                                            can set a NotStarted edition's opening date before publishing the registration
                                                            link itself (round 3's bug); (b) a Series race can have its own
                                                            RegistrationOpensMinutesBeforeRace window already open
                                                            (EditionStatusHelpers.cs:103-126) even while the edition-level
                                                            registrationStatus is still NotStarted — that race's distances entry won't read
                                                            as unavailable, so isAllUnavailableForRegistration is false and this chip
                                                            correctly stays out of the way of that race's own working Register button
                                                            (round 3's unconditional top branch broke this). */}
                                                        {isAllUnavailableForRegistration(comp.distances) && comp.registrationStatus === 'NotStarted' && comp.registrationOpens ? (
                                                            <Chip
                                                                label={t('races.registrationOpensOn', { date: formatNextDate(comp.registrationOpens.slice(0, 10), t) })}
                                                                size="small"
                                                                color="info"
                                                                sx={{ fontSize: '0.75rem' }}
                                                            />
                                                        ) : comp.registrationUrl && comp.daysUntil != null && comp.daysUntil >= 0 && !isAllUnavailableForRegistration(comp.distances) && isRegistrationRequired(comp.registrationStatus) ? (
                                                            <Button size="small" variant="contained" href={comp.registrationUrl} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                {t('races.register', 'Register')}
                                                            </Button>
                                                        ) : null}
                                                        {comp.organizerWebsite && (
                                                            <Button size="small" variant="outlined" href={comp.organizerWebsite} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                {t('races.organizerSite')}
                                                            </Button>
                                                        )}
                                                        {comp.resultsUrl && (comp.daysUntil == null || comp.daysUntil < 0) && (
                                                            <Button size="small" variant="outlined" href={comp.resultsUrl} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                {t('races.results', 'Results')}
                                                            </Button>
                                                        )}
                                                        <GalleryCompact galleries={comp.galleries} variant="button" />
                                                        {comp.youtubeUrl && (
                                                            <Button size="small" variant="outlined" href={comp.youtubeUrl} target="_blank" rel="noopener noreferrer" startIcon={<VideocamIcon sx={{ fontSize: 14 }} color="error" />} endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                                                                360°
                                                            </Button>
                                                        )}
                                                    </Stack>
                                                )}
                                            </Stack>
                                            {/* Row 3: date + countdown */}
                                            {!isEffectivelyCancelled(comp) && (comp.displayDate ?? comp.nextEditionDate) && (
                                                <Stack direction="row" alignItems="center" gap={0.5} sx={{ mt: 0.5 }} flexWrap="wrap">
                                                    <EventDateBadge dateStr={(comp.displayDate ?? comp.nextEditionDate)!} endDateStr={comp.endDisplayDate} />
                                                    <CalendarMonthIcon sx={{ fontSize: 13, color: 'text.secondary' }} />
                                                    <Typography variant="body2" color="text.secondary" noWrap>
                                                        {formatDateRange((comp.displayDate ?? comp.nextEditionDate)!, comp.endDisplayDate, t)}
                                                    </Typography>
                                                    {comp.daysUntil != null && (
                                                        <Chip
                                                            label={isOngoingPastDayTwo(comp.daysUntil, comp.displayDate, comp.endDisplayDate)
                                                                ? t('races.ongoing')
                                                                : getCountdownLabel(comp.daysUntil, t)}
                                                            color={getCountdownColor(comp.daysUntil)}
                                                            size="small"
                                                            sx={{
                                                                fontWeight: 700,
                                                                ...(comp.daysUntil === 0 && !isOngoingPastDayTwo(comp.daysUntil, comp.displayDate, comp.endDisplayDate) && {
                                                                    animation: 'pulseToday 1.5s ease-in-out infinite',
                                                                    '@keyframes pulseToday': {
                                                                        '0%, 100%': { transform: 'scale(1)', boxShadow: 'none' },
                                                                        '50%': { transform: 'scale(1.06)', boxShadow: `0 0 8px ${alpha(theme.palette.error.main, 0.6)}` },
                                                                    },
                                                                }),
                                                            }}
                                                        />
                                                    )}
                                                </Stack>
                                            )}
                                            {/* Announcement */}
                                            {(comp.alertMessage || comp.alertMessageEn) && (
                                                <Alert severity={(comp.alertSeverity as 'info' | 'success' | 'warning' | 'error') ?? 'info'} sx={{ mt: 0.75, borderRadius: 1.5, py: 0, alignItems: 'center', '& .MuiAlert-message': { py: 0.5 } }}>
                                                    <Typography variant="body2">{loc(comp.alertMessage, comp.alertMessageEn)}</Typography>
                                                </Alert>
                                            )}
                                            {/* Row 4: location · km away */}
                                            {(comp.locationName || (userLocation && comp.gpxPointLat != null)) && !isEffectivelyCancelled(comp) && (
                                                <Stack direction="row" alignItems="center" gap={0.5} sx={{ mt: 0.5 }} flexWrap="wrap">
                                                    {comp.locationName && (
                                                        <>
                                                            <LocationOnIcon sx={{ fontSize: 13, color: 'text.secondary' }} />
                                                            <Typography variant="body2" color="text.secondary" noWrap>{comp.locationName}</Typography>
                                                        </>
                                                    )}
                                                    {userLocation && comp.gpxPointLat != null && comp.gpxPointLng != null && (
                                                        <>
                                                            {comp.locationName && <FiberManualRecordIcon sx={{ fontSize: 5, color: 'text.disabled' }} />}
                                                            <NearMeIcon sx={{ fontSize: 13, color: 'primary.main' }} />
                                                            <Typography variant="body2" color="primary.main" fontWeight={500} noWrap>
                                                                {formatDistanceKm(haversineKm(userLocation.lat, userLocation.lng, comp.gpxPointLat, comp.gpxPointLng))}
                                                            </Typography>
                                                        </>
                                                    )}
                                                </Stack>
                                            )}

                                            {/* Row 5: distances */}
                                            {comp.distances && comp.distances.length > 0 && (
                                                <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: 0.75 }} alignItems="center">
                                                    {groupDistances(comp.distances).map((d, i) => (
                                                        <Tooltip key={i} title={d.ticketStatus && d.ticketStatus !== 'Available' ? t(`races.ticketStatus.${d.ticketStatus}`, d.ticketStatus) : ''}>
                                                            <Chip
                                                                label={d.count > 1 ? `${d.count} × ${d.label}` : d.label}
                                                                size="small"
                                                                variant="outlined"
                                                                clickable
                                                                color={getTicketStatusColor(d.ticketStatus)}
                                                                onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/events/${comp.slug}`); }}
                                                            />
                                                        </Tooltip>
                                                    ))}
                                                </Stack>
                                            )}

                                            {/* Row 5b: tags */}
                                            {renderEventTagChips(comp.tags)}

                                            {/* Resale link */}
                                            {isEnabled('resale_tickets', false)
                                                && (comp.activityType === 'Running' || comp.activityType === 'TrailRunning')
                                                && comp.distances?.some(d => d.ticketStatus === 'SoldOut')
                                                && !hasRegistrationClosed(comp.registrationCloses) && (
                                                <Box sx={{ mt: 0.75 }}>
                                                    <Link
                                                        href={t('races.table.resaleHref')}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        variant="body2"
                                                        onClick={(e: React.MouseEvent) => e.stopPropagation()}
                                                    >
                                                        {t('races.table.resaleLink', 'Ticket resale')}
                                                    </Link>
                                                </Box>
                                            )}

                                            {/* Row 6: truncated description preview */}
                                            {(comp.description || comp.descriptionEn) && (
                                                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
                                                    {truncateWords(loc(comp.description, comp.descriptionEn) ?? '', 20)}
                                                </Typography>
                                            )}
                                            <Typography variant="caption" color="primary" sx={{ mt: 0.75, display: 'block', fontWeight: 500, textAlign: 'right' }}>
                                                {t('common.viewDetails')} →
                                            </Typography>
                                        </CardContent>
                                    </CardActionArea>
                                    <Tooltip title={isFavoriteEvent(comp.slug) ? t('races.removeFavorite') : t('races.addFavorite')}>
                                        <IconButton
                                            size="small"
                                            onClick={(e) => { e.stopPropagation(); toggleFavoriteEvent(comp.slug); }}
                                            sx={{ position: 'absolute', top: 6, right: 6, zIndex: 1, bgcolor: 'background.paper', '&:hover': { bgcolor: 'action.hover' } }}
                                        >
                                            {isFavoriteEvent(comp.slug) ? <StarIcon fontSize="small" color="warning" /> : <StarBorderIcon fontSize="small" />}
                                        </IconButton>
                                    </Tooltip>
                                </Card>
                                </SwipeableCard>
                                </Box>
                                );
                                });
                            })()}
                        </Stack>
                        </>
                    )
                ) : viewMode === 'table' ? (
                    <Suspense fallback={<Box display="flex" justifyContent="center" py={4}><CircularProgress /></Box>}>
                        <EventTableView events={sortedFiltered} userLocation={userLocation} onToggleFavorite={toggleFavoriteEvent} isFavoriteEvent={isFavoriteEvent} weekRange={weekRange} months={filters.months} sortField={sortField} sortDir={sortDir} onSortChange={handleTableSortChange} tagsEnabled={tagsEnabled} onToggleTag={toggleTag} />
                    </Suspense>
                ) : (
                    <Suspense fallback={<Box display="flex" justifyContent="center" py={4}><CircularProgress /></Box>}>
                        <EventMapView events={filtered} />
                    </Suspense>
                )}

                {/* Swipe-left QR share dialog for event cards */}
                {shareEventSlug && (() => {
                    const ev = upcoming.find(e => e.slug === shareEventSlug);
                    if (!ev) return null;
                    return (
                        <EventQRShare
                            slug={ev.slug}
                            eventName={loc(ev.name, ev.nameEn) ?? ev.name}
                            open
                            onClose={() => setShareEventSlug(null)}
                        />
                    );
                })()}
            </Container>

            {/* Site QR FAB */}
            <Tooltip title={t('races.shareQR')} placement="left">
                <Fab
                    color="primary"
                    size="medium"
                    onClick={() => { trackSiteQROpen(); setSiteQROpen(true); }}
                    sx={{
                        position: 'fixed',
                        bottom: 80,
                        right: 16,
                        zIndex: 1200,
                        '@keyframes pulseFab': {
                            '0%': { boxShadow: `0 0 0 0 ${alpha(theme.palette.primary.main, 0.5)}` },
                            '70%': { boxShadow: `0 0 0 10px ${alpha(theme.palette.primary.main, 0)}` },
                            '100%': { boxShadow: `0 0 0 0 ${alpha(theme.palette.primary.main, 0)}` },
                        },
                        animation: 'pulseFab 2s ease-in-out 3',
                    }}
                    aria-label={t('races.shareQR')}
                >
                    <QrCode2Icon />
                </Fab>
            </Tooltip>

            {/* Site QR dialog */}
            {(() => {
                const isIcelandic = i18n.language === 'is';
                const welcomePath = isIcelandic ? '/velkomin' : '/welcome';
                const siteUrl = `${window.location.origin}${welcomePath}?utm_source=expo&utm_medium=qr&utm_campaign=marathon-expo-2026`;
                return (
                    <Dialog open={siteQROpen} onClose={() => setSiteQROpen(false)} maxWidth="xs" fullWidth>
                        <DialogTitle sx={{ textAlign: 'center', pb: 0 }}>
                            hlaupadagskra.is
                        </DialogTitle>
                        <DialogContent>
                            <Box display="flex" flexDirection="column" alignItems="center" py={2} gap={2}>
                                <Box sx={{ p: 2, bgcolor: 'white', borderRadius: 2 }}>
                                    <QRCodeSVG value={siteUrl} size={200} level="H" includeMargin />
                                </Box>
                                <Typography variant="body2" color="text.secondary" align="center">
                                    {t('races.shareQRHint')}
                                </Typography>
                                <Button
                                    variant="outlined"
                                    size="small"
                                    startIcon={siteQRCopied ? <CheckIcon /> : <ContentCopyIcon />}
                                    color={siteQRCopied ? 'success' : 'primary'}
                                    onClick={() => {
                                        navigator.clipboard.writeText(siteUrl).then(() => {
                                            setSiteQRCopied(true);
                                            if (siteQRCopiedTimer.current) clearTimeout(siteQRCopiedTimer.current);
                                            siteQRCopiedTimer.current = setTimeout(() => setSiteQRCopied(false), 2000);
                                        }).catch(() => {});
                                    }}
                                    sx={{ textTransform: 'none' }}
                                >
                                    {siteQRCopied ? t('qr.linkCopied') : t('qr.copyLink')}
                                </Button>
                            </Box>
                        </DialogContent>
                        <DialogActions>
                            <Button onClick={() => setSiteQROpen(false)}>{t('qr.close')}</Button>
                        </DialogActions>
                    </Dialog>
                );
            })()}
        </Layout>
    );
}
