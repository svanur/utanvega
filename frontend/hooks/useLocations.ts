import { useQuery } from '@tanstack/react-query';
import { API_URL, Trail, EventClimate } from './useTrails';

export interface Location {
    id: string;
    name: string;
    nameEn?: string | null;
    slug: string;
    description?: string;
    descriptionEn?: string | null;
    type: string;
    parentId?: string;
    parentName?: string;
    parentNameEn?: string;
    latitude?: number;
    longitude?: number;
    radius?: number;
    childrenCount: number;
    trailsCount: number;
    // #1707: GeoJSON Polygon string for the location's saved boundary (#1705), null/omitted for
    // the vast majority of locations that don't have one yet.
    boundaryGeoJson?: string | null;
}

export interface LocationTreeNode {
    id: string;
    name: string;
    nameEn: string | null;
    slug: string;
    type: string;
    trailsCount: number;
    totalTrailsCount: number;
    children: LocationTreeNode[];
}

export interface LocationWithTrails {
    location: Location;
    childLocations: Location[];
    trails: Trail[];
}

// #1780: `enabled` defaults to true so every caller that doesn't pass it (LocationsPage,
// EventMapView, etc.) keeps fetching unconditionally; TrailMapView passes its own
// showLocationBoundaries prop through so LocationDetailsPage/CompetitionDetailPage, which never
// render location boundaries, skip the GET /api/v1/locations fetch entirely.
export function useLocations(enabled = true) {
    const { data: locations = [], isPending, error: queryError } = useQuery<Location[]>({
        queryKey: ['locations'],
        queryFn: () => fetch(`${API_URL}/api/v1/locations`)
            .then(res => {
                if (!res.ok) throw new Error('Failed to fetch locations');
                return res.json() as Promise<Location[]>;
            }),
        staleTime: 10 * 60 * 1000,
        enabled,
    });
    return {
        locations,
        loading: isPending,
        error: queryError instanceof Error ? queryError.message : null,
    };
}

// #2018: a fresh `[]` literal as the inline default gives `tree` a new array identity on every
// render while the query is pending/undefined, which breaks `Object.is` comparisons in effect
// dependencies (RacesPage.tsx had to add manual content-equality guards around this exact
// instability). A module-level constant keeps the fallback reference stable across renders.
const EMPTY_TREE: LocationTreeNode[] = [];

// #2041: `enabled` defaults to true so every existing caller (TrailList, RacesPage,
// LocationDetailsPage) keeps fetching unconditionally; TrailMapView/EventMapView pass their own
// showLocationBoundaries-derived flag through, so CompetitionDetailPage/LocationDetailsPage's map
// view — which never renders the multi-location boundary overlay — doesn't pick up a second,
// redundant GET /api/v1/locations/tree fetch just because TrailMapView now needs the tree too.
export function useLocationTree(enabled = true) {
    const { data: tree = EMPTY_TREE, isPending, error: queryError } = useQuery<LocationTreeNode[]>({
        queryKey: ['location-tree'],
        queryFn: () => fetch(`${API_URL}/api/v1/locations/tree`)
            .then(res => {
                if (!res.ok) throw new Error('Failed to fetch location tree');
                return res.json() as Promise<LocationTreeNode[]>;
            }),
        staleTime: 10 * 60 * 1000,
        enabled,
    });
    return {
        tree,
        loading: isPending,
        error: queryError instanceof Error ? queryError.message : null,
    };
}

export function useLocationBySlug(slug: string | undefined) {
    const { data: locationWithTrails = null, isPending, error: queryError } = useQuery<LocationWithTrails | null>({
        queryKey: ['location', slug],
        queryFn: () => fetch(`${API_URL}/api/v1/locations/${slug}`)
            .then(res => {
                if (!res.ok) {
                    if (res.status === 404) throw new Error('Location not found');
                    throw new Error('Failed to fetch location');
                }
                return res.json() as Promise<LocationWithTrails>;
            }),
        enabled: !!slug,
        staleTime: 5 * 60 * 1000,
    });
    return {
        ...locationWithTrails,
        loading: isPending && !!slug,
        error: queryError instanceof Error ? queryError.message : null,
    };
}

// #1801: Location-keyed sibling of useEventClimate (useTrails.ts) — same historical-climate-
// normals shape/staleTime, reusing the EventClimate type as-is (the backend's ClimateDto is
// identical either way, only how the coordinate gets resolved differs) rather than declaring a
// second type for the same shape. month/day are optional here — unlike the event endpoint, the
// backend defaults both to the current UTC date server-side when neither is supplied, since a
// Location has no inherent target date the way an event's displayDate/nextEditionDate does; this
// hook deliberately never passes a caller-picked date (no date picker — default-to-today only).
export function useLocationClimate(locationSlug?: string, month?: number, day?: number) {
    const { data: climate = null, isPending, error: queryError } = useQuery<EventClimate | null>({
        queryKey: ['location-climate', locationSlug, month, day],
        queryFn: () => {
            const dateParams = month && day ? `?month=${month}&day=${day}` : '';
            return fetch(`${API_URL}/api/v1/locations/${locationSlug}/climate${dateParams}`)
                .then(res => {
                    if (!res.ok) throw new Error('Climate data unavailable');
                    return res.json() as Promise<EventClimate>;
                });
        },
        enabled: !!locationSlug,
        staleTime: 24 * 60 * 60 * 1000,
    });
    const loading = isPending && !!locationSlug;
    const error = queryError instanceof Error ? queryError.message : queryError ? String(queryError) : null;
    return { climate, loading, error };
}
