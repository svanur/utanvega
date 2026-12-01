import type { SortField, SortDir } from '../components/EventTableView';

// #1953: EventTableView's column clicks speak a raw SortField/SortDir pair; RacesPage's list-view
// sort dropdown speaks three named options (events have no shared SortOption type the way trails
// do in useTrails.ts, so this union is declared here instead of imported). These two pure
// functions are the single translation point between them — used both to derive one view's sort
// state from the other's, and to read/write the shared `sort`/`dir` URL params in RacesPage.tsx.
// Unlike trailSort.ts (#1948), there's no pre-existing `?sort=` link to preserve for events, so no
// isTableSortField/isLegacySortOption disambiguation step is needed here.
export type EventSortOption = 'date' | 'distance' | 'name';

export function sortOptionToTableSort(option: EventSortOption): { field: SortField; dir: SortDir } {
    switch (option) {
        case 'date': return { field: 'daysUntil', dir: 'asc' };
        case 'distance': return { field: 'distance', dir: 'asc' };
        case 'name': return { field: 'name', dir: 'asc' };
    }
}

export function tableSortToSortOption(field: SortField, dir: SortDir): EventSortOption | null {
    if (field === 'daysUntil' && dir === 'asc') return 'date';
    if (field === 'distance' && dir === 'asc') return 'distance';
    if (field === 'name' && dir === 'asc') return 'name';
    return null; // table-only fields, and overlapping fields/directions with no named token
}
