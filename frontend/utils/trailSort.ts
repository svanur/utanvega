import type { SortOption } from '../hooks/useTrails';
import type { SortField, SortDir } from '../components/TrailTableView';

// #1948: the list-view sort dropdown speaks six named SortOptions (distance/name/shortest/longest/
// elevation/popular — see useTrails.ts); the table view sorts by a raw column (SortField + SortDir
// — see TrailTableView.tsx). These two pure functions are the single translation point between
// them, used both to seed one view's sort state from the other on viewMode switch, and to read/
// write the shared `sort`/`dir` URL params in TrailList.tsx. Keep them as exact inverses of each
// other for the six named pairs — a round trip through both must be a no-op.
export function sortOptionToTableSort(option: SortOption): { field: SortField; dir: SortDir } | null {
    switch (option) {
        case 'distance': return { field: 'distance', dir: 'asc' };
        case 'name': return { field: 'name', dir: 'asc' };
        case 'shortest': return { field: 'length', dir: 'asc' };
        case 'longest': return { field: 'length', dir: 'desc' };
        case 'elevation': return { field: 'elevationGain', dir: 'desc' };
        case 'popular': return { field: 'popularity', dir: 'desc' };
        default: return null;
    }
}

export function tableSortToSortOption(field: SortField, dir: SortDir): SortOption | null {
    if (field === 'distance' && dir === 'asc') return 'distance';
    if (field === 'name' && dir === 'asc') return 'name';
    if (field === 'length' && dir === 'asc') return 'shortest';
    if (field === 'length' && dir === 'desc') return 'longest';
    if (field === 'elevationGain' && dir === 'desc') return 'elevation';
    if (field === 'popularity' && dir === 'desc') return 'popular';
    return null; // table-only fields, and overlapping fields/directions with no named token
}

// #2001: Record<SortField, true> forces a compile error here if TrailTableView's SortField union
// ever gains or loses a member without this object being updated in lockstep — TS rejects both a
// missing key and an excess one against a Record<SortField, true> type. TABLE_SORT_FIELDS (used to
// recognize a raw table-column name in the `sort` URL param, as opposed to one of the six legacy
// SortOption tokens below) is derived from this object's keys rather than hand-copied from the
// union, so the two can no longer drift apart silently.
const SORT_FIELD_MEMBERSHIP: Record<SortField, true> = {
    name: true, length: true, elevationGain: true, elevationLoss: true, difficulty: true, activityType: true, distance: true, location: true, duration: true, popularity: true,
};
export const TABLE_SORT_FIELDS: readonly SortField[] = Object.keys(SORT_FIELD_MEMBERSHIP) as SortField[];

export function isTableSortField(value: string): value is SortField {
    return (TABLE_SORT_FIELDS as readonly string[]).includes(value);
}

// The six legacy tokens the list-view dropdown, and every bookmark made before #1948, speak.
export const LEGACY_SORT_OPTIONS: readonly SortOption[] = ['distance', 'name', 'shortest', 'longest', 'elevation', 'popular'];

export function isLegacySortOption(value: string): value is SortOption {
    return (LEGACY_SORT_OPTIONS as readonly string[]).includes(value);
}
