import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageTitle } from '../hooks/usePageTitle';
import {
    Container,
    Typography,
    Box,
    Grid,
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
    ToggleButtonGroup,
    ToggleButton,
    Tooltip,
    Button,
    Checkbox,
    alpha,
    useTheme
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import SortIcon from '@mui/icons-material/Sort';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import ViewListIcon from '@mui/icons-material/ViewList';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import { MapContainer, TileLayer, Marker, Polygon, Tooltip as LeafletTooltip, useMap, LayersControl } from 'react-leaflet';
import MarkerClusterGroup from '@changey/react-leaflet-markercluster';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import Layout from '../components/Layout';
import { MapAttributionSync } from '../components/TrailMapView';
import { LeafletTooltipThemeStyles } from '../components/LeafletTooltipStyles';
import { geoJsonBoundaryToLatLngParts, getBoundaryPathOptions, SIMPLEMAPS_CC_BY_ATTRIBUTION } from '../components/locationBoundary';
import { computeFitBoundsPoints } from './locationsFitBounds';
import { useLocations, Location } from '../hooks/useLocations';
import { useFavoriteLocations } from '../hooks/useFavoriteLocations';
import { useLocalize } from '../utils/localize';
import { useTrails, Trail } from '../hooks/useTrails';
import RunningLoader from '../components/RunningLoader';
import { toUserFriendlyFetchError } from '../utils/apiErrors';

const activityEmoji: Record<string, string> = {
    hiking: '🥾',
    trailrunning: '🏃‍♀️',
    running: '🏃‍♂️',
    cycling: '🚴',
};

const difficultyColors: Record<string, string> = {
    Easy: '#4caf50',
    Moderate: '#ff9800',
    Hard: '#f44336',
    Expert: '#9c27b0',
    Extreme: '#212121',
};

interface LocationStats {
    trailCount: number;
    totalKm: number;
    totalElevationGain: number;
    activityCounts: Record<string, number>;
    difficulties: Record<string, number>;
    topDifficulty: string | null;
}

function computeLocationStats(trails: Trail[], locationSlug: string): LocationStats {
    const matching = trails.filter(t =>
        t.locations.some(l => l.slug === locationSlug)
    );
    const activityCounts: Record<string, number> = {};
    const difficulties: Record<string, number> = {};
    let totalKm = 0;
    let totalElevationGain = 0;

    for (const t of matching) {
        totalKm += t.length / 1000;
        totalElevationGain += t.elevationGain;
        const act = t.activityType?.toLowerCase() || 'unknown';
        activityCounts[act] = (activityCounts[act] || 0) + 1;
        if (t.difficulty) {
            difficulties[t.difficulty] = (difficulties[t.difficulty] || 0) + 1;
        }
    }

    const diffOrder = ['Extreme', 'Expert', 'Hard', 'Moderate', 'Easy'];
    const topDifficulty = diffOrder.find(d => difficulties[d]) || null;

    return {
        trailCount: matching.length,
        totalKm: Math.round(totalKm * 10) / 10,
        totalElevationGain: Math.round(totalElevationGain),
        activityCounts,
        difficulties,
        topDifficulty,
    };
}

type SortField = 'trails' | 'distance' | 'name';

// #1740: takes the full (unfiltered-by-coords) location list so a boundary-only location (no
// lat/long yet, e.g. the first one added via #1705 without a center point) still reaches the
// fit-bounds calc — today it's rendered via locationsWithBoundary's own Polygon layer below but
// never counted here, so the map's initial view can sit anywhere relative to it.
// #1786: mirrors TrailMapView's ChangeView — fitBounds must run from a useEffect keyed on the
// computed bounds, not directly in the render body, or every re-render (e.g. hoveredSlug changing
// on Polygon mouseover/mouseout, #1708) resets the user's zoom/pan. `bounds` is memoized off
// `locations` alone, so hover-only state changes elsewhere in LocationsPage don't recompute it.
// #1802: `locations` is typed as the narrower Pick (not the full `Location`) because the
// drill-down click handler passes a one-item array with only `boundaryGeoJson` set (latitude/
// longitude deliberately omitted) to force computeFitBoundsPoints's boundary-ring branch — see
// `fitBoundsLocations` below.
function FitBounds({ locations }: { locations: Pick<Location, 'latitude' | 'longitude' | 'boundaryGeoJson'>[] }) {
    const map = useMap();
    const bounds = useMemo(() => {
        const points = computeFitBoundsPoints(locations);
        if (points.length === 0) return null;
        const b = L.latLngBounds(points);
        return b.isValid() ? b : null;
    }, [locations]);

    useEffect(() => {
        if (bounds) {
            map.fitBounds(bounds, { padding: [40, 40] });
        }
    }, [bounds, map]);

    return null;
}

type LocationsPageProps = {
    mode: PaletteMode;
    onToggleMode: () => void;
};

export default function LocationsPage({ mode, onToggleMode }: LocationsPageProps) {
    const { t } = useTranslation();
    usePageTitle(t('nav.locations'));
    const localize = useLocalize();
    const { locations, loading, error } = useLocations();
    const { trails } = useTrails();
    const { favoriteLocations, toggleFavoriteLocation, isFavoriteLocation } = useFavoriteLocations();
    const navigate = useNavigate();
    const theme = useTheme();
    const isDark = theme.palette.mode === 'dark';
    const [search, setSearch] = useState('');
    const [sortBy, setSortBy] = useState<SortField>('trails');
    const [showMap, setShowMap] = useState(true);
    const [favoritesOnly, setFavoritesOnly] = useState(false);
    // #1708: shared between the map's boundary Polygon layer and the list Cards — hovering (or
    // tapping, via click) either one highlights both, independent of MarkerClusterGroup's own
    // marker state.
    const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
    // #1802: set when a top-level boundary shape with children is clicked (drill-down). Holds the
    // clicked Location itself (not just its slug) so both the card list and FitBounds can read its
    // `id` (to filter children by parentId) and `boundaryGeoJson` (to zoom to its extent) without a
    // second lookup. Cleared by the breadcrumb/back control to return to the full top-level view.
    const [drilldownLocation, setDrilldownLocation] = useState<Location | null>(null);
    // #2028: a launch pad for /trails, not a display filter — deliberately kept independent of
    // `filtered` (search/sort/favoritesOnly) and of `baseLocations` (drill-down) so narrowing the
    // visible grid never drops an already-selected slug. Component state only, not the URL: this
    // page's selection is not meant to survive a reload, unlike the destination filter it feeds.
    const [selectedSlugs, setSelectedSlugs] = useState<string[]>([]);

    // #2037: InstallBanner (frontend/components/InstallBanner.tsx) is mounted globally in
    // App.tsx and has no way to know this page's local selection state, so it can't size
    // itself around the selection bar below. Publish the bar's height as a CSS custom
    // property on the document root instead of wiring a new cross-component state channel
    // — InstallBanner reads it to lift itself clear above the bar rather than overlapping
    // it. Cleared on unmount/deselect so other pages/InstallBanner don't inherit a stale offset.
    //
    // Measured via ResizeObserver, not a hardcoded constant: review on this PR (#2037) flagged
    // that a static px guess desyncs the moment the bar's content wraps (e.g. Icelandic's longer
    // strings — the default locale — on a narrow viewport pushing the Stack to two lines), which
    // re-opens exactly the overlap this fix targets. The same measured value also sizes the grid
    // spacer below so the two never disagree the way #2038 describes.
    const [selectionBarHeight, setSelectionBarHeight] = useState(0);
    const selectionBarRef = useRef<HTMLDivElement | null>(null);
    const isSelectionBarVisible = selectedSlugs.length > 0;

    useEffect(() => {
        const root = document.documentElement;
        const el = selectionBarRef.current;
        if (!el) {
            setSelectionBarHeight(0);
            root.style.removeProperty('--locations-selection-bar-height');
            return;
        }
        const measure = () => {
            const height = el.offsetHeight;
            setSelectionBarHeight(height);
            root.style.setProperty('--locations-selection-bar-height', `${height}px`);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => {
            observer.disconnect();
            root.style.removeProperty('--locations-selection-bar-height');
        };
    }, [isSelectionBarVisible]);

    const toggleSelected = (slug: string) => {
        setSelectedSlugs(prev => prev.includes(slug) ? prev.filter(s => s !== slug) : [...prev, slug]);
    };

    // #2028: hands off to TrailList's own `locations=slug1,slug2` parsing (TrailList.tsx:440) and
    // its descendant-inclusive OR-across-slugs filter (useTrails.ts:285) — this page does no
    // filtering of its own, it only builds the URL.
    const handleViewSelected = () => {
        const params = new URLSearchParams();
        params.set('locations', selectedSlugs.join(','));
        navigate(`/trails?${params.toString()}`);
    };

    const statsMap = useMemo(() => {
        const m: Record<string, LocationStats> = {};
        for (const loc of locations) {
            m[loc.slug] = computeLocationStats(trails, loc.slug);
        }
        return m;
    }, [locations, trails]);

    // #1802: the drilled-into region's own children, or the full flat list when nothing is
    // drilled into — this (not `locations` directly) is what search/sort/favorites filter below,
    // so a drill-down also narrows the card list, per the issue's acceptance criteria.
    const baseLocations = useMemo(
        () => drilldownLocation ? locations.filter(l => l.parentId === drilldownLocation.id) : locations,
        [locations, drilldownLocation]
    );

    const filtered = useMemo(() => {
        let result = [...baseLocations];
        if (search.trim()) {
            const q = search.toLowerCase();
            result = result.filter(l =>
                l.name.toLowerCase().includes(q) ||
                (l.nameEn?.toLowerCase().includes(q) ?? false) ||
                l.type.toLowerCase().includes(q) ||
                l.description?.toLowerCase().includes(q) ||
                (l.descriptionEn?.toLowerCase().includes(q) ?? false)
            );
        }
        if (favoritesOnly) {
            result = result.filter(l => favoriteLocations.includes(l.slug));
        }
        result.sort((a, b) => {
            const sa = statsMap[a.slug];
            const sb = statsMap[b.slug];
            if (sortBy === 'trails') return (sb?.trailCount || 0) - (sa?.trailCount || 0);
            if (sortBy === 'distance') return (sb?.totalKm || 0) - (sa?.totalKm || 0);
            return (localize(a.name, a.nameEn) ?? a.name).localeCompare(localize(b.name, b.nameEn) ?? b.name, 'is');
        });
        return result;
    }, [baseLocations, search, sortBy, favoritesOnly, favoriteLocations, statsMap, localize]);

    const locationsWithCoords = useMemo(() =>
        filtered.filter(l => l.latitude && l.longitude),
        [filtered]
    );

    // #1708: locations with a saved boundary (#1705), rendered as Polygon outlines on the index
    // map alongside (not instead of) the dot markers above.
    const locationsWithBoundary = useMemo(() =>
        filtered.filter(l => l.boundaryGeoJson),
        [filtered]
    );

    // #1764: a landsvæði Region boundary is simplemaps.com (CC BY 4.0) — show that credit whenever
    // one is among the shapes currently rendered, same attribution shown on LocationDetailsPage.
    const hasSimplemapsBoundary = useMemo(() =>
        locationsWithBoundary.some(l => l.type === 'Region'),
        [locationsWithBoundary]
    );

    // #1802: what FitBounds zooms to. Drilled into a region → fit its own boundary extent (the
    // shape that was just clicked), not `filtered` (now its children) — a region can carry both a
    // center point and a boundary, and computeFitBoundsPoints prefers the point when present, so
    // latitude/longitude are left out here to force its boundary-ring branch. Not drilled in → the
    // existing top-level behavior, fitting around everything currently shown. Memoized (not a
    // fresh array literal every render) so the #1786 effect-guard inside FitBounds still holds —
    // hover-only re-renders (hoveredSlug) must not recompute this and re-trigger fitBounds.
    const fitBoundsLocations = useMemo(
        () => drilldownLocation
            ? [{ latitude: undefined, longitude: undefined, boundaryGeoJson: drilldownLocation.boundaryGeoJson }]
            : filtered,
        [drilldownLocation, filtered]
    );

    const getCircleColor = (loc: Location) => {
        const stats = statsMap[loc.slug];
        if (!stats || stats.trailCount === 0) return theme.palette.grey[400];
        if (stats.trailCount >= 5) return theme.palette.primary.main;
        if (stats.trailCount >= 2) return theme.palette.secondary.main;
        return theme.palette.info.main;
    };

    if (loading) {
        return (
            <Layout mode={mode} onToggleMode={onToggleMode}>
                <Box display="flex" justifyContent="center" alignItems="center" minHeight="50vh">
                    <RunningLoader />
                </Box>
            </Layout>
        );
    }

    if (error) {
        return (
            <Layout mode={mode} onToggleMode={onToggleMode}>
                <Container sx={{ mt: 4 }}>
                    <Alert severity="error">{toUserFriendlyFetchError(error, t('common.dataLoadUnavailable'))}</Alert>
                </Container>
            </Layout>
        );
    }

    return (
        <Layout mode={mode} onToggleMode={onToggleMode} breadcrumb={[{ label: t('nav.trails'), to: '/trails' }, { label: t('nav.locations') }]}>
            <Container maxWidth="md" sx={{ py: 3 }}>
                <Typography variant="h4" component="h1" fontWeight="bold" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <LocationOnIcon sx={{ fontSize: 32, color: theme.palette.primary.main }} />
                    {t('locations.title')}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    {/* #1822: once drilled into a region, the site-wide totals above are
                        misleading — scope both numbers to the region's own children (`filtered`)
                        and their trail counts (`statsByLocation`, i.e. `statsMap` here), summed. */}
                    {drilldownLocation
                        ? t('locations.subtitle', {
                            locationCount: filtered.length,
                            trailCount: filtered.reduce((sum, l) => sum + (statsMap[l.slug]?.trailCount || 0), 0),
                        })
                        : t('locations.subtitle', { locationCount: locations.length, trailCount: trails.length })}
                </Typography>

                {/* #1802: drill-down breadcrumb — only visible once a region has been clicked into
                    (drilldownLocation set). The button is the only way back to the full top-level
                    map + card list; it's a real 44px touch target (sx minHeight/minWidth), not a
                    small text link, per the issue's mobile-tap requirement. */}
                {drilldownLocation && (
                    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ mb: 2 }} aria-label="breadcrumb">
                        <Button
                            size="small"
                            startIcon={<ArrowBackIcon sx={{ fontSize: 18 }} />}
                            onClick={() => setDrilldownLocation(null)}
                            sx={{ minHeight: 44, minWidth: 44, textTransform: 'none', flexShrink: 0 }}
                        >
                            {t('locations.backToAllRegions')}
                        </Button>
                        <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>/</Typography>
                        <Typography
                            variant="body2"
                            fontWeight="bold"
                            noWrap
                            sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                        >
                            {localize(drilldownLocation.name, drilldownLocation.nameEn) ?? drilldownLocation.name}
                        </Typography>
                    </Stack>
                )}

                {/* Map Hero */}
                {/* #1754: gate on boundary-only locations too (#1708), not just coord-bearing ones,
                    so an all-boundary-only dataset still mounts the map (markers, Polygon outlines, FitBounds). */}
                {showMap && (locationsWithCoords.length > 0 || locationsWithBoundary.length > 0) && (
                    <Box sx={{
                        height: { xs: 260, sm: 350 },
                        borderRadius: '16px',
                        overflow: 'hidden',
                        mb: 3,
                        border: `1px solid ${theme.palette.divider}`,
                    }}>
                        <MapContainer
                            center={[64.9, -18.5]}
                            zoom={6}
                            style={{ height: '100%', width: '100%' }}
                            zoomControl={false}
                        >
                            {/* #1781: dark-mode-aware override for Leaflet's hardcoded-white .leaflet-tooltip */}
                            <LeafletTooltipThemeStyles theme={theme} />
                            <MapAttributionSync text={hasSimplemapsBoundary ? SIMPLEMAPS_CC_BY_ATTRIBUTION : null} />
                            <LayersControl key={isDark ? 'dark' : 'light'} position="topleft">
                                <LayersControl.BaseLayer checked={!isDark} name={t('map.street')}>
                                    <TileLayer
                                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                                    />
                                </LayersControl.BaseLayer>
                                <LayersControl.BaseLayer checked={isDark} name={t('map.dark')}>
                                    <TileLayer
                                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/">CARTO</a>'
                                        url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
                                    />
                                </LayersControl.BaseLayer>
                                <LayersControl.BaseLayer name={t('map.topo')}>
                                    <TileLayer
                                        url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
                                        attribution='&copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>)'
                                        maxZoom={17}
                                    />
                                </LayersControl.BaseLayer>
                            </LayersControl>
                            <MarkerClusterGroup
                                chunkedLoading
                                maxClusterRadius={40}
                                spiderfyOnMaxZoom
                                showCoverageOnHover={false}
                            >
                            {locationsWithCoords.map(loc => {
                                const stats = statsMap[loc.slug];
                                const count = stats?.trailCount || 0;
                                const color = getCircleColor(loc);
                                const icon = L.divIcon({
                                    className: '',
                                    html: `<div style="
                                        background: ${color};
                                        width: 28px; height: 28px;
                                        border-radius: 50%;
                                        border: 2px solid white;
                                        box-shadow: 0 2px 6px rgba(0,0,0,0.3);
                                        display: flex; align-items: center; justify-content: center;
                                        color: white; font-weight: 700; font-size: 11px;
                                    ">${count}</div>`,
                                    iconSize: [28, 28],
                                    iconAnchor: [14, 14],
                                });
                                return (
                                    <Marker
                                        key={loc.id}
                                        position={[loc.latitude!, loc.longitude!]}
                                        icon={icon}
                                        eventHandlers={{
                                            // #1821: mirror the boundary Polygon's #1802 click branch so
                                            // the dot-marker and its own boundary shape agree on what a
                                            // click/tap does — a region (childrenCount > 0) drills down,
                                            // a leaf (childrenCount === 0) navigates straight to its
                                            // detail page, same destination the card click already uses.
                                            // This replaces the old unconditional scrollToCard.
                                            click: () => {
                                                if (loc.childrenCount > 0) {
                                                    setDrilldownLocation(loc);
                                                } else {
                                                    navigate(`/locations/${loc.slug}`);
                                                }
                                            },
                                        }}
                                    >
                                        <LeafletTooltip direction="top" offset={[0, -14]}>
                                            <Typography variant="caption" fontWeight="bold">{localize(loc.name, loc.nameEn) ?? loc.name}</Typography>
                                            <Typography variant="caption" display="block" color="text.secondary">
                                                {count} {count === 1 ? 'trail' : 'trails'}
                                            </Typography>
                                        </LeafletTooltip>
                                    </Marker>
                                );
                            })}
                            </MarkerClusterGroup>
                            {/* #1708: boundary outlines — a separate layer outside MarkerClusterGroup
                                so shapes never join/affect dot-marker clustering. Interactive (unlike
                                TrailMapView's static context polygon): hover/tap highlights the shape
                                and its list card together.
                                #1802: click/tap branches on childrenCount — a region (childrenCount >
                                0) drills down (zoom to its extent + narrow the card list to its
                                children, via drilldownLocation/fitBoundsLocations/baseLocations
                                above) rather than scrolling to its own card, which no longer exists
                                as a separate concept once drilled in; a leaf (childrenCount === 0)
                                navigates straight to its detail page, same destination the card
                                click below already uses. This replaces the old unconditional
                                scrollToCard — Leaflet already forwards touch taps as `click` here,
                                same as before, so tap-to-drill/tap-to-navigate works without extra
                                touch handling. */}
                            {locationsWithBoundary.flatMap(loc => {
                                const parts = geoJsonBoundaryToLatLngParts(loc.boundaryGeoJson!);
                                if (!parts) return [];
                                const isHovered = hoveredSlug === loc.slug;
                                // #1739: one <Polygon> per part so a MultiPolygon boundary (e.g. an
                                // exclave) renders as several disconnected outlines, all sharing the
                                // same hover/click handlers so hovering/clicking any part highlights
                                // the same location card.
                                return parts.map((part, index) => (
                                    <Polygon
                                        key={`boundary-${loc.id}-${index}`}
                                        positions={part}
                                        pathOptions={getBoundaryPathOptions(theme, isHovered)}
                                        eventHandlers={{
                                            mouseover: () => setHoveredSlug(loc.slug),
                                            mouseout: () => setHoveredSlug(null),
                                            click: () => {
                                                if (loc.childrenCount > 0) {
                                                    setDrilldownLocation(loc);
                                                } else {
                                                    navigate(`/locations/${loc.slug}`);
                                                }
                                            },
                                        }}
                                    >
                                        <LeafletTooltip direction="center" sticky>
                                            <Typography variant="caption" fontWeight="bold">{localize(loc.name, loc.nameEn) ?? loc.name}</Typography>
                                        </LeafletTooltip>
                                    </Polygon>
                                ));
                            })}
                            <FitBounds locations={fitBoundsLocations} />
                        </MapContainer>
                    </Box>
                )}

                {/* Search & Sort Bar */}
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 2 }}>
                    <TextField
                        size="small"
                        placeholder={t('locations.searchPlaceholder')}
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        sx={{ flex: 1 }}
                        InputProps={{
                            startAdornment: (
                                <InputAdornment position="start">
                                    <SearchIcon fontSize="small" />
                                </InputAdornment>
                            ),
                            endAdornment: search ? (
                                <InputAdornment position="end">
                                    <IconButton
                                        size="small"
                                        onClick={() => setSearch('')}
                                        aria-label={t('common.clear', 'Clear search')}
                                    >
                                        <CloseIcon fontSize="small" />
                                    </IconButton>
                                </InputAdornment>
                            ) : undefined,
                        }}
                    />
                    <ToggleButtonGroup
                        size="small"
                        value={sortBy}
                        exclusive
                        onChange={(_, v) => v && setSortBy(v)}
                    >
                        <ToggleButton value="trails">
                            <Tooltip title={t('locations.sortByTrails')}><SortIcon sx={{ fontSize: 18 }} /></Tooltip>
                        </ToggleButton>
                        <ToggleButton value="name">
                            <Tooltip title={t('locations.sortAlphabetically')}><Typography variant="caption" sx={{ fontWeight: 'bold', lineHeight: 1 }}>AÖ</Typography></Tooltip>
                        </ToggleButton>
                    </ToggleButtonGroup>
                    <ToggleButtonGroup
                        size="small"
                        value={showMap ? 'map' : 'list'}
                        exclusive
                        onChange={(_, v) => v && setShowMap(v === 'map')}
                    >
                        <ToggleButton value="map" sx={{ minWidth: 44, minHeight: 44 }}><Tooltip title={t('locations.showMap')}><PlaceOutlinedIcon sx={{ fontSize: 18 }} /></Tooltip></ToggleButton>
                        <ToggleButton value="list" sx={{ minWidth: 44, minHeight: 44 }}><Tooltip title={t('locations.hideMap')}><ViewListIcon sx={{ fontSize: 18 }} /></Tooltip></ToggleButton>
                    </ToggleButtonGroup>
                    <Tooltip title={t('locations.favoritesOnly')}>
                        <IconButton
                            size="small"
                            onClick={() => setFavoritesOnly(f => !f)}
                            color={favoritesOnly ? 'warning' : 'default'}
                            aria-label={t('locations.favoritesOnly')}
                            aria-pressed={favoritesOnly}
                            sx={{ minWidth: 44, minHeight: 44 }}
                        >
                            {favoritesOnly ? <StarIcon sx={{ fontSize: 18 }} /> : <StarBorderIcon sx={{ fontSize: 18 }} />}
                        </IconButton>
                    </Tooltip>
                </Stack>

                {/* #2028: selection action bar — a launch pad to /trails, not a display filter for
                    this page's own grid. Renders only once >=1 card is selected (first AC).
                    #2034: fixed to the viewport bottom (not CSS `position: sticky`, which would
                    only re-engage once this element's normal flow position neared the viewport's
                    bottom edge from below — it sits above the grid, so it would just scroll off
                    the top like any other element) so it stays visible on long lists regardless
                    of scroll position. zIndex is pinned to theme.zIndex.appBar — one step below
                    ScrollToTopButton's 1200 (Layout.tsx), so the FAB still paints and receives
                    clicks on top of this bar's corner rather than this bar stealing its tap
                    target. InstallBanner's 1300 used to sit above this bar's zIndex too, but
                    being a full-width bottom overlay it fully covered this bar's controls rather
                    than just a corner — #2037 fixed that by having InstallBanner read the
                    --locations-selection-bar-height CSS var (set from the ResizeObserver above,
                    not a hardcoded px guess, so Icelandic's longer strings wrapping this Stack
                    to two lines on a narrow viewport can't desync it) and lift itself clear
                    above this bar instead of relying on zIndex order alone. */}
                {selectedSlugs.length > 0 && (
                    <Box
                        ref={selectionBarRef}
                        sx={{
                            position: 'fixed',
                            bottom: 0,
                            left: 0,
                            right: 0,
                            zIndex: theme.zIndex.appBar,
                            bgcolor: 'background.paper',
                            borderTop: `1px solid ${theme.palette.primary.main}`,
                            boxShadow: theme.shadows[8],
                            py: 1,
                        }}
                    >
                        <Container maxWidth="md">
                            <Stack
                                direction="row"
                                spacing={1}
                                alignItems="center"
                                justifyContent="space-between"
                                flexWrap="wrap"
                                useFlexGap
                                sx={{
                                    p: 1.5,
                                    borderRadius: '12px',
                                    bgcolor: alpha(theme.palette.primary.main, 0.08),
                                }}
                            >
                                <Typography variant="body2" fontWeight={600}>
                                    {t('locations.selectedCount', { count: selectedSlugs.length })}
                                </Typography>
                                <Stack direction="row" spacing={1}>
                                    <Button size="small" onClick={() => setSelectedSlugs([])}>
                                        {t('common.clear')}
                                    </Button>
                                    <Button size="small" variant="contained" onClick={handleViewSelected}>
                                        {t('locations.viewSelected')}
                                    </Button>
                                </Stack>
                            </Stack>
                        </Container>
                    </Box>
                )}
                {/* Reserve the space the fixed bar above occupies so it doesn't cover the last
                    row of cards — sized from the same ResizeObserver measurement as the
                    --locations-selection-bar-height CSS var above (not an independent px guess)
                    so this spacer and the bar's real footprint can't drift apart (#2038). */}
                {selectedSlugs.length > 0 && <Box sx={{ height: selectionBarHeight }} aria-hidden="true" />}

                {/* Location Cards */}
                <Grid container spacing={2}>
                    {filtered.map(loc => {
                        const stats = statsMap[loc.slug];
                        const isFavorited = isFavoriteLocation(loc.slug);
                        const isSelected = selectedSlugs.includes(loc.slug);
                        return (
                            <Grid item xs={12} sm={6} key={loc.id}>
                                <Card
                                    elevation={2}
                                    onMouseEnter={() => setHoveredSlug(loc.slug)}
                                    onMouseLeave={() => setHoveredSlug(null)}
                                    sx={{
                                        borderRadius: '16px',
                                        position: 'relative',
                                        transition: 'transform 0.3s ease, box-shadow 0.3s ease, outline 0.3s ease',
                                        '&:hover': { transform: 'translateY(-3px)', boxShadow: 6 },
                                        // #1708: mirrors the map boundary Polygon's hover state back onto
                                        // the card, so hovering either one highlights both together.
                                        ...(hoveredSlug === loc.slug && {
                                            outline: `3px solid ${theme.palette.secondary.main}`,
                                            boxShadow: 6,
                                        }),
                                        height: '100%',
                                        display: 'flex',
                                        flexDirection: 'column',
                                    }}
                                >
                                    <CardActionArea
                                        onClick={() => navigate(`/locations/${loc.slug}`)}
                                        sx={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}
                                    >
                                        <CardContent sx={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                                            {/* Header */}
                                            {/* #2028: pl:4.5 mirrors the title's own pr:4.5 below —
                                                reserves room so the icon+title row clears the
                                                selection checkbox absolutely-positioned over the
                                                card's top-left corner, same reasoning as pr:4.5
                                                clearing the favorite star at top-right. */}
                                            <Stack direction="row" alignItems="center" spacing={1} mb={0.5} sx={{ pl: 4.5 }}>
                                                <LocationOnIcon color="primary" />
                                                <Typography variant="h6" fontWeight="bold" sx={{ lineHeight: 1.3, flex: 1, pr: 4.5 }}>
                                                    {localize(loc.name, loc.nameEn) ?? loc.name}
                                                </Typography>
                                            </Stack>

                                            {/* Type & Parent */}
                                            <Stack direction="row" spacing={0.5} mb={1} flexWrap="wrap">
                                                <Chip label={t(`locations.type${loc.type}`)} size="small" variant="outlined" color="secondary" />
                                                {loc.parentName && (
                                                    <Chip label={loc.parentName} size="small" variant="outlined" />
                                                )}
                                            </Stack>

                                            {/* Description */}
                                            {(loc.description || loc.descriptionEn) && (
                                                <Typography variant="body2" color="text.secondary" sx={{
                                                    mb: 1.5,
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                    display: '-webkit-box',
                                                    WebkitLineClamp: 2,
                                                    WebkitBoxOrient: 'vertical',
                                                }}>
                                                    {localize(loc.description, loc.descriptionEn)}
                                                </Typography>
                                            )}

                                            {/* Stats (pushed to bottom) */}
                                            <Box sx={{ mt: 'auto' }}>
                                                {/* Activity Breakdown */}
                                                {stats && Object.keys(stats.activityCounts).length > 0 && (
                                                    <Stack direction="row" spacing={1} mb={1} flexWrap="wrap" useFlexGap>
                                                        {Object.entries(stats.activityCounts).map(([act, count]) => (
                                                            <Chip
                                                                key={act}
                                                                label={`${activityEmoji[act] || '🏞️'} ${count}`}
                                                                size="small"
                                                                sx={{
                                                                    bgcolor: alpha(theme.palette.primary.main, 0.08),
                                                                    fontWeight: 500,
                                                                    fontSize: '0.75rem',
                                                                }}
                                                            />
                                                        ))}
                                                    </Stack>
                                                )}

                                                {/* Difficulty dots */}
                                                {stats && Object.keys(stats.difficulties).length > 0 && (
                                                    <Stack direction="row" spacing={0.5} mb={1} alignItems="center">
                                                        {['Easy', 'Moderate', 'Hard', 'Expert', 'Extreme']
                                                            .filter(d => stats.difficulties[d])
                                                            .map(d => (
                                                                <Tooltip key={d} title={`${d}: ${stats.difficulties[d]}`}>
                                                                    <Box sx={{
                                                                        width: 8,
                                                                        height: 8,
                                                                        borderRadius: '50%',
                                                                        bgcolor: difficultyColors[d],
                                                                    }} />
                                                                </Tooltip>
                                                            ))}
                                                    </Stack>
                                                )}

                                                {/* Summary line */}
                                                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                                                    <Typography variant="caption" color="text.secondary" fontWeight={600}>
                                                        {stats?.trailCount || loc.trailsCount} {t('locations.trails')}
                                                    </Typography>
                                                    {stats && stats.totalKm > 0 && (
                                                        <>
                                                            <Typography variant="caption" color="text.secondary">·</Typography>
                                                            <Typography variant="caption" color="text.secondary">
                                                                {stats.totalKm} km
                                                            </Typography>
                                                        </>
                                                    )}
                                                    {stats && stats.totalElevationGain > 0 && (
                                                        <>
                                                            <Typography variant="caption" color="text.secondary">·</Typography>
                                                            <Typography variant="caption" color="text.secondary">
                                                                ↑ {stats.totalElevationGain} m
                                                            </Typography>
                                                        </>
                                                    )}
                                                    {loc.childrenCount > 0 && (
                                                        <>
                                                            <Typography variant="caption" color="text.secondary">·</Typography>
                                                            <Typography variant="caption" color="text.secondary">
                                                                {t('locations.subLocations', { count: loc.childrenCount })}
                                                            </Typography>
                                                        </>
                                                    )}
                                                </Stack>
                                            </Box>
                                        </CardContent>
                                    </CardActionArea>
                                    {/* #2028: mirrors the favorite star's absolute-positioning technique
                                        (sibling of CardActionArea, not a descendant) so toggling
                                        selection never fires the card's own navigate — placed at the
                                        opposite corner (top-left) so the two 44x44 targets never
                                        overlap.
                                        #2035: Checkbox vs. IconButton have different default padding
                                        (9px vs 8px) and the Checkbox needs an explicit borderRadius:
                                        '50%' since it isn't circular by default. Verified by rendering
                                        at 375px and 1440px that this doesn't cause a visible mismatch —
                                        both controls end up with an identical 44x44 circle and a
                                        centered 24x24 icon (10px offset each side), because the fixed
                                        width/height overrides the default padding and both components
                                        use the same flex-centering for their icon. No change needed. */}
                                    <Tooltip title={isSelected ? t('locations.deselectLocation') : t('locations.selectLocation')}>
                                        <Checkbox
                                            checked={isSelected}
                                            onChange={() => toggleSelected(loc.slug)}
                                            inputProps={{ 'aria-label': isSelected ? t('locations.deselectLocation') : t('locations.selectLocation') }}
                                            sx={{
                                                position: 'absolute',
                                                top: 8,
                                                left: 8,
                                                zIndex: 1,
                                                bgcolor: 'background.paper',
                                                borderRadius: '50%',
                                                '&:hover': { bgcolor: 'action.hover' },
                                                width: 44,
                                                height: 44,
                                            }}
                                        />
                                    </Tooltip>
                                    <Tooltip title={isFavorited ? t('locations.removeFavorite') : t('locations.addFavorite')}>
                                        <IconButton
                                            onClick={() => toggleFavoriteLocation(loc.slug)}
                                            aria-label={isFavorited ? t('locations.removeFavorite') : t('locations.addFavorite')}
                                            aria-pressed={isFavorited}
                                            sx={{
                                                position: 'absolute',
                                                top: 8,
                                                right: 8,
                                                zIndex: 1,
                                                bgcolor: 'background.paper',
                                                '&:hover': { bgcolor: 'action.hover' },
                                                width: 44,
                                                height: 44,
                                            }}
                                        >
                                            {isFavorited ? <StarIcon color="warning" /> : <StarBorderIcon />}
                                        </IconButton>
                                    </Tooltip>
                                </Card>
                            </Grid>
                        );
                    })}
                </Grid>

                {filtered.length === 0 && (
                    <Box sx={{ textAlign: 'center', py: 8 }}>
                        <LocationOnIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
                        <Typography variant="h6" color="text.secondary">
                            {favoritesOnly ? t('locations.noFavorites') : (search ? t('locations.noMatch') : t('locations.noLocations'))}
                        </Typography>
                        {favoritesOnly && (
                            <Button size="small" sx={{ mt: 1 }} onClick={() => setFavoritesOnly(false)}>
                                {t('locations.showAllLocations')}
                            </Button>
                        )}
                    </Box>
                )}
            </Container>
        </Layout>
    );
}
