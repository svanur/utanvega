import React, { useEffect, useMemo, useState } from 'react';
import { MapContainer, TileLayer, Marker, Polygon, Popup, Tooltip } from 'react-leaflet';
import MarkerClusterGroup from '@changey/react-leaflet-markercluster';
import L from 'leaflet';
import { Box, Typography, Chip, Button, Paper, IconButton, useTheme } from '@mui/material';
import MyLocationIcon from '@mui/icons-material/MyLocation';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router-dom';
import CalendarTodayIcon from '@mui/icons-material/CalendarToday';
import type { EventSummary } from '../hooks/useEvents';
import { useLocations, useLocationTree, LocationTreeNode } from '../hooks/useLocations';
import { getCountdownColor, getCountdownLabel, isOngoingPastDayTwo } from '../utils/eventUtils';
import { useLocalize } from '../utils/localize';
import { geoJsonBoundaryToLatLngParts, getBoundaryPathOptions, SIMPLEMAPS_CC_BY_ATTRIBUTION } from './locationBoundary';
import { MapAttributionSync } from './TrailMapView';
import { LeafletTooltipThemeStyles, LeafletPopupThemeStyles } from './LeafletTooltipStyles';
import MapFollowController from './MapFollowController';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerIconRetina from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';

// Fix Leaflet default marker icons
// @ts-expect-error - Leaflet internal _getIconUrl not in type definitions
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
    iconRetinaUrl: markerIconRetina,
    iconUrl: markerIcon,
    shadowUrl: markerShadow,
});

// #2046: Set-vs-Set containment without spreading either to an array — walks the smaller set and
// early-returns on first shared member, so a large descendant/tagged set costs O(min(|a|,|b|)) in
// the worst case instead of a full array materialize + linear scan.
function setsIntersect<T>(a: Set<T>, b: Set<T>): boolean {
    const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
    for (const item of smaller) {
        if (larger.has(item)) return true;
    }
    return false;
}

const userLocationIcon = L.divIcon({
    className: '',
    html: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="8" fill="#1976d2" fill-opacity="0.9" stroke="white" stroke-width="2"/>
        <circle cx="10" cy="10" r="3" fill="white"/>
    </svg>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
    popupAnchor: [0, -12],
});

interface EventMapViewProps {
    events: EventSummary[];
}

const ICELAND_CENTER: [number, number] = [64.96, -18.5];
const ICELAND_ZOOM = 6;

const EventMapView: React.FC<EventMapViewProps> = ({ events }) => {
    const { t } = useTranslation();
    const loc = useLocalize();
    const theme = useTheme();
    const { locations } = useLocations();
    // #2041: the location tree — walks a tagged sub-location (e.g. a municipality) up to its
    // ancestor region so that region's boundary lights up too, mirroring TrailList.tsx's
    // descendant-slug pattern for its own location filter dropdown (id-keyed here instead of
    // slug-keyed, since EventSummary only carries locationId, not a location slug).
    const { tree: locationTree } = useLocationTree();
    const [followMe, setFollowMe] = useState(false);
    const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
    // #1776: one location's boundary shape hovered (or tapped — Leaflet's default tap-to-open
    // behavior on touch) at a time, independent of MarkerClusterGroup's own marker state. Keyed by
    // locationId rather than slug (EventSummary only carries locationId, not the location's slug).
    const [hoveredLocationId, setHoveredLocationId] = useState<string | null>(null);

    // Start watching position only when the user activates follow mode
    useEffect(() => {
        if (!followMe || !navigator.geolocation) return;
        const watchId = navigator.geolocation.watchPosition(
            (pos) => setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            (err) => console.warn('Geolocation error:', err),
            { enableHighAccuracy: true },
        );
        return () => navigator.geolocation.clearWatch(watchId);
    }, [followMe]);

    const eventsWithCoords = useMemo(() => {
        const locationMap = new Map(locations.map(l => [l.id, l]));
        return events
            .map(e => {
                if (e.gpxPointLat != null && e.gpxPointLng != null) {
                    return { ...e, lat: e.gpxPointLat, lng: e.gpxPointLng };
                }
                if (e.locationId) {
                    const loc = locationMap.get(e.locationId);
                    if (loc?.latitude != null && loc?.longitude != null) {
                        return { ...e, lat: loc.latitude, lng: loc.longitude };
                    }
                }
                return null;
            })
            .filter((e): e is NonNullable<typeof e> => e !== null);
    }, [events, locations]);

    // #2041: id -> every descendant id (self excluded), flattened from the location tree — same
    // pattern TrailList.tsx uses for its location filter dropdown, rebuilt independently here per
    // #2041's explicit call against extracting a shared hook/util for it.
    const descendantIds = useMemo(() => {
        const descendants = new Map<string, Set<string>>();
        function flatten(nodes: LocationTreeNode[]): string[] {
            const allIds: string[] = [];
            for (const node of nodes) {
                const childIds = flatten(node.children);
                descendants.set(node.id, new Set(childIds));
                allIds.push(node.id, ...childIds);
            }
            return allIds;
        }
        flatten(locationTree);
        return descendants;
    }, [locationTree]);

    // #1776/#2041: distinct locations behind the current events that have a saved boundary
    // (Location.boundaryGeoJson, #1705) — rendered as Polygon outlines alongside (not instead of)
    // the event pins above, adapting LocationsPage.tsx's boundary-overlay pattern (#1708) from
    // "every location" to "every location among these events". A region whose boundary has an
    // event tagged to a *descendant* location (e.g. a municipality) rather than the region itself
    // still counts — #2041 — via descendantIds above, so a region only ever drops out when
    // neither it nor any descendant has an event currently in view.
    const boundaryLocations = useMemo(() => {
        const taggedIds = new Set(events.map(e => e.locationId).filter((id): id is string => id != null));
        return locations.filter((l): l is typeof l & { boundaryGeoJson: string } => {
            if (!l.boundaryGeoJson) return false;
            if (taggedIds.has(l.id)) return true;
            const descendants = descendantIds.get(l.id);
            return !!descendants && setsIntersect(descendants, taggedIds);
        });
    }, [events, locations, descendantIds]);

    // #1764/#1776: a landsvæði Region boundary is simplemaps.com (CC BY 4.0) — surface that credit
    // whenever one is among the shapes currently rendered, same gate LocationsPage.tsx/
    // LocationDetailsPage.tsx use for the same data.
    const hasSimplemapsBoundary = useMemo(() =>
        boundaryLocations.some(l => l.type === 'Region'),
        [boundaryLocations]
    );

    const markerCluster = useMemo(() => (
        <MarkerClusterGroup
            chunkedLoading
            maxClusterRadius={50}
            spiderfyOnMaxZoom
            showCoverageOnHover={false}
        >
            {eventsWithCoords.map(event => (
                <Marker key={event.id} position={[event.lat, event.lng]}>
                    <Popup>
                        <Box sx={{ minWidth: 180 }}>
                            <Typography variant="subtitle2" fontWeight={700}>
                                {loc(event.name, event.nameEn) ?? event.name}
                            </Typography>
                            {event.locationName && (
                                <Typography variant="caption" color="text.secondary" display="block">
                                    📍 {event.locationName}
                                </Typography>
                            )}
                            {event.daysUntil !== null && event.status !== 'Cancelled' && (
                                <Chip
                                    icon={<CalendarTodayIcon sx={{ fontSize: 12 }} />}
                                    label={
                                        isOngoingPastDayTwo(event.daysUntil, event.displayDate, event.endDisplayDate) ? t('races.ongoing')
                                        : getCountdownLabel(event.daysUntil, t)
                                    }
                                    size="small"
                                    color={getCountdownColor(event.daysUntil)}
                                    variant="outlined"
                                    sx={{ mt: 0.5 }}
                                />
                            )}
                            <Button
                                component={RouterLink}
                                to={`/events/${event.slug}`}
                                size="small"
                                sx={{ mt: 1, display: 'block' }}
                            >
                                {t('common.viewDetails', 'View Details')}
                            </Button>
                        </Box>
                    </Popup>
                </Marker>
            ))}
        </MarkerClusterGroup>
    ), [eventsWithCoords, loc, t]);

    return (
        <Box sx={{ height: 500, width: '100%', maxWidth: '100%', borderRadius: 2, overflow: 'hidden', position: 'relative' }}>
            <Paper
                elevation={3}
                sx={{
                    position: 'absolute',
                    top: 10,
                    right: 10,
                    zIndex: 1100,
                    borderRadius: '50%',
                    overflow: 'hidden',
                }}
            >
                <IconButton
                    size="small"
                    onClick={() => setFollowMe(f => !f)}
                    color={followMe ? 'primary' : 'default'}
                    title={followMe ? t('map.stopFollowing') : t('map.followLocation')}
                    aria-label="follow my location"
                    sx={{
                        backgroundColor: followMe ? 'rgba(25,118,210,0.1)' : 'white',
                        '&:hover': { backgroundColor: followMe ? 'rgba(25,118,210,0.2)' : '#f5f5f5' },
                    }}
                >
                    <MyLocationIcon fontSize="small" />
                </IconButton>
            </Paper>
            <MapContainer
                center={ICELAND_CENTER}
                zoom={ICELAND_ZOOM}
                style={{ height: '100%', width: '100%' }}
                scrollWheelZoom={true}
            >
                <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                {/* #1781: dark-mode-aware override for Leaflet's hardcoded-white .leaflet-tooltip */}
                <LeafletTooltipThemeStyles theme={theme} />
                {/* #1785: same, for Leaflet's hardcoded-white .leaflet-popup */}
                <LeafletPopupThemeStyles theme={theme} />
                <MapAttributionSync text={hasSimplemapsBoundary ? SIMPLEMAPS_CC_BY_ATTRIBUTION : null} />
                <MapFollowController
                    followMe={followMe}
                    userLocation={userLocation}
                    returnCenter={ICELAND_CENTER}
                    returnZoom={ICELAND_ZOOM}
                    onDrag={() => setFollowMe(false)}
                />
                {/* #1776: boundary outlines — rendered outside/before MarkerClusterGroup so shapes
                    never join marker clustering and always sit beneath the pins. Hovering (or
                    tapping, on touch — Leaflet's default behavior) any part highlights the whole
                    shape and shows the location's localized name. */}
                {boundaryLocations.flatMap(location => {
                    const parts = geoJsonBoundaryToLatLngParts(location.boundaryGeoJson);
                    if (!parts) return [];
                    const isHovered = hoveredLocationId === location.id;
                    // #1739: one <Polygon> per part so a MultiPolygon boundary (e.g. an exclave)
                    // renders as several disconnected outlines, all sharing the same hover
                    // handlers so hovering/tapping any part highlights the same location.
                    return parts.map((part, index) => (
                        <Polygon
                            key={`boundary-${location.id}-${index}`}
                            positions={part}
                            pathOptions={getBoundaryPathOptions(theme, isHovered)}
                            eventHandlers={{
                                mouseover: () => setHoveredLocationId(location.id),
                                mouseout: () => setHoveredLocationId(null),
                            }}
                        >
                            <Tooltip direction="center" sticky>
                                <Typography variant="caption" fontWeight="bold">
                                    {loc(location.name, location.nameEn) ?? location.name}
                                </Typography>
                            </Tooltip>
                        </Polygon>
                    ));
                })}
                {markerCluster}
                {userLocation && (
                    <Marker position={[userLocation.lat, userLocation.lng]} icon={userLocationIcon} />
                )}
            </MapContainer>
        </Box>
    );
};

export default EventMapView;
