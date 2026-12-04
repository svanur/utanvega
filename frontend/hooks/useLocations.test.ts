// @vitest-environment jsdom
//
// #2018: useLocationTree() used to default its React Query `data` with an inline `= []`, giving
// `tree` a brand-new array identity on every render while the query was pending/undefined. Callers
// that depend on `tree` in an effect dependency array (RacesPage.tsx) saw that as a changed
// dependency every render, risking an infinite effect loop. These tests assert the pending-state
// fallback is now a single stable reference, and that resolved-data behaviour is unchanged.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLocationTree, type LocationTreeNode } from './useLocations';

afterEach(cleanup);

function wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
}

function makeNode(slug: string, overrides: Partial<LocationTreeNode> = {}): LocationTreeNode {
    return {
        id: slug,
        name: slug,
        nameEn: null,
        slug,
        type: 'Region',
        trailsCount: 0,
        totalTrailsCount: 0,
        children: [],
        ...overrides,
    };
}

describe('useLocationTree (#2018)', () => {
    it('returns an Object.is-stable tree reference across renders while the query is pending/unresolved', async () => {
        // Never resolves within the test, so every render observes the pending fallback.
        vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));

        const { result, rerender } = renderHook(() => useLocationTree(), { wrapper });

        const firstTree = result.current.tree;
        expect(result.current.loading).toBe(true);

        rerender();

        expect(Object.is(result.current.tree, firstTree)).toBe(true);
    });

    it('reflects fetched data once the mocked fetch resolves', async () => {
        const data = [makeNode('austurland'), makeNode('vesturland')];
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve(data),
        } as Response)));

        const { result } = renderHook(() => useLocationTree(), { wrapper });

        await waitFor(() => expect(result.current.loading).toBe(false));

        expect(result.current.tree).toEqual(data);
        expect(result.current.tree.map(n => n.slug)).toEqual(['austurland', 'vesturland']);
    });
});

// #2041: TrailMapView/EventMapView pass their own showLocationBoundaries-derived flag through so
// CompetitionDetailPage/LocationDetailsPage's map view doesn't pick up a redundant
// GET /api/v1/locations/tree fetch, mirroring useLocations' own `enabled` param (#1780).
describe('useLocationTree enabled gating (#2041)', () => {
    it('does not fetch when enabled is false', async () => {
        const fetchSpy = vi.fn(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve([]),
        } as Response));
        vi.stubGlobal('fetch', fetchSpy);

        const { result } = renderHook(() => useLocationTree(false), { wrapper });

        expect(result.current.tree).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
