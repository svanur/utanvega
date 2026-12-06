import { describe, expect, it } from 'vitest';
import { pathToPage } from './App';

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
