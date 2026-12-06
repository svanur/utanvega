import { describe, expect, it, vi } from 'vitest';

// Importing './App' pulls in its whole module graph, including hooks/supabase.ts, which
// calls requireEnv('VITE_SUPABASE_URL') at module-evaluation time (see #1950) — this throws
// in CI/any clean checkout with no .env.local. Mock it here, the same workaround other
// *.test.tsx files use for the same chain, so pathToPage can be imported in isolation.
vi.mock('./hooks/supabase', () => ({ supabase: {} }));

const { pathToPage } = await import('./App');

// Issue #2081: pathToPage() had explicit startsWith() prefix cases for every other
// nested-route page (/events, /trails, /locations, /organizers, /photographers) but not
// /tags, even though #2022 gave tags its own nested routes (/tags/new, /tags/:slug). Any
// /tags/* path other than the bare /tags fell through to the exact-match lookup and then
// to the 'dashboard' default, so /tags/new and /tags/:slug rendered the dashboard instead
// of TagDetailPage. Covers the bare path (unchanged behavior) plus the two nested paths.
describe('pathToPage — /tags prefix match', () => {
    it('resolves the bare /tags path to tags', () => {
        expect(pathToPage('/tags')).toBe('tags');
    });

    it('resolves /tags/new to tags', () => {
        expect(pathToPage('/tags/new')).toBe('tags');
    });

    it('resolves /tags/<slug> to tags', () => {
        expect(pathToPage('/tags/some-tag-slug')).toBe('tags');
    });
});
