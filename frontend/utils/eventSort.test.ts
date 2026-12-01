import { describe, it, expect } from 'vitest';
import { sortOptionToTableSort, tableSortToSortOption, type EventSortOption } from './eventSort';
import type { SortField, SortDir } from '../components/EventTableView';

// #1953: eventSort.ts is the single translation point between the list-view dropdown's 3
// EventSortOptions and the table-view's raw SortField/SortDir columns — these two mapping
// functions must stay exact inverses of each other for the 3 named pairs, and null everywhere
// else. Truth tables below cover every EventSortOption and a representative sample of SortField
// values outside those 3 pairs. Mirrors trailSort.test.ts's (#1948) structure, minus the
// isTableSortField/isLegacySortOption disambiguation tests — events have no pre-existing `?sort=`
// legacy token to disambiguate from.
describe('sortOptionToTableSort (#1953)', () => {
    it.each<[EventSortOption, { field: SortField; dir: SortDir }]>([
        ['date', { field: 'daysUntil', dir: 'asc' }],
        ['distance', { field: 'distance', dir: 'asc' }],
        ['name', { field: 'name', dir: 'asc' }],
    ])('%s -> %j', (option, expected) => {
        expect(sortOptionToTableSort(option)).toEqual(expected);
    });
});

describe('tableSortToSortOption (#1953)', () => {
    it.each<[SortField, SortDir, EventSortOption | null]>([
        // The 3 named pairs, exact inverse of sortOptionToTableSort above.
        ['daysUntil', 'asc', 'date'],
        ['distance', 'asc', 'distance'],
        ['name', 'asc', 'name'],
        // Same field, opposite direction from a named pair — no named token for this.
        ['daysUntil', 'desc', null],
        ['distance', 'desc', null],
        ['name', 'desc', null],
        // Table-only fields, either direction.
        ['nextEditionDate', 'asc', null],
        ['nextEditionDate', 'desc', null],
        ['locationName', 'asc', null],
        ['locationName', 'desc', null],
        ['activityType', 'asc', null],
        ['activityType', 'desc', null],
        ['type', 'asc', null],
        ['type', 'desc', null],
    ])('(%s, %s) -> %s', (field, dir, expected) => {
        expect(tableSortToSortOption(field, dir)).toBe(expected);
    });

    it('round-trips every sortOptionToTableSort result back to its original EventSortOption', () => {
        const options: EventSortOption[] = ['date', 'distance', 'name'];
        for (const option of options) {
            const mapped = sortOptionToTableSort(option);
            expect(tableSortToSortOption(mapped.field, mapped.dir)).toBe(option);
        }
    });
});
