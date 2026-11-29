import { describe, it, expect } from 'vitest';
import {
    sortOptionToTableSort,
    tableSortToSortOption,
    isTableSortField,
    isLegacySortOption,
    TABLE_SORT_FIELDS,
    LEGACY_SORT_OPTIONS,
} from './trailSort';
import type { SortOption } from '../hooks/useTrails';
import type { SortField, SortDir } from '../components/TrailTableView';

// #1948: trailSort.ts is the single translation point between the list-view dropdown's 6
// SortOptions and the table-view's raw SortField/SortDir columns — these two mapping functions
// must stay exact inverses of each other for the 6 named pairs, and null everywhere else. Truth
// tables below cover every SortOption and a representative sample of SortField values outside
// those 6 pairs.
describe('sortOptionToTableSort (#1948)', () => {
    it.each<[SortOption, { field: SortField; dir: SortDir } | null]>([
        ['distance', { field: 'distance', dir: 'asc' }],
        ['name', { field: 'name', dir: 'asc' }],
        ['shortest', { field: 'length', dir: 'asc' }],
        ['longest', { field: 'length', dir: 'desc' }],
        ['elevation', { field: 'elevationGain', dir: 'desc' }],
        ['popular', { field: 'popularity', dir: 'desc' }],
    ])('%s -> %j', (option, expected) => {
        expect(sortOptionToTableSort(option)).toEqual(expected);
    });
});

describe('tableSortToSortOption (#1948)', () => {
    it.each<[SortField, SortDir, SortOption | null]>([
        // The 6 named pairs, exact inverse of sortOptionToTableSort above.
        ['distance', 'asc', 'distance'],
        ['name', 'asc', 'name'],
        ['length', 'asc', 'shortest'],
        ['length', 'desc', 'longest'],
        ['elevationGain', 'desc', 'elevation'],
        ['popularity', 'desc', 'popular'],
        // Same field, opposite direction from a named pair — no named token for this.
        ['distance', 'desc', null],
        ['name', 'desc', null],
        ['elevationGain', 'asc', null],
        ['popularity', 'asc', null],
        // Table-only fields, either direction.
        ['elevationLoss', 'asc', null],
        ['elevationLoss', 'desc', null],
        ['difficulty', 'asc', null],
        ['activityType', 'desc', null],
        ['location', 'asc', null],
        ['duration', 'desc', null],
    ])('(%s, %s) -> %s', (field, dir, expected) => {
        expect(tableSortToSortOption(field, dir)).toBe(expected);
    });

    it('round-trips every sortOptionToTableSort result back to its original SortOption', () => {
        for (const option of LEGACY_SORT_OPTIONS) {
            const mapped = sortOptionToTableSort(option);
            if (mapped === null) continue; // no legacy option currently maps to null
            expect(tableSortToSortOption(mapped.field, mapped.dir)).toBe(option);
        }
    });
});

describe('isTableSortField / isLegacySortOption (#1948)', () => {
    it('recognizes every declared SortField name', () => {
        for (const field of TABLE_SORT_FIELDS) {
            expect(isTableSortField(field)).toBe(true);
        }
    });

    it('recognizes every declared legacy SortOption token', () => {
        for (const option of LEGACY_SORT_OPTIONS) {
            expect(isLegacySortOption(option)).toBe(true);
        }
    });

    it('rejects garbage values for both', () => {
        expect(isTableSortField('not-a-field')).toBe(false);
        expect(isLegacySortOption('not-an-option')).toBe(false);
    });

    it('a SortField name that is not also a legacy SortOption token is not recognized as one', () => {
        // 'distance' and 'name' are deliberately both — every other SortField name is table-only.
        expect(isLegacySortOption('length')).toBe(false);
        expect(isLegacySortOption('elevationLoss')).toBe(false);
    });
});
