import { vi } from 'vitest';

// jsdom (unlike a real browser) doesn't implement Element.scrollIntoView at all — calling it
// throws "not a function" rather than silently no-op'ing, which would abort scrollToCard
// (LocationsPage.tsx:189) before it ever reaches the DOM highlight this file asserts on. Stubbed
// once, globally, as a no-op — the click tests below assert scrollToCard's *style* side effect,
// never that scrolling itself occurred.
//
// Guarded: vitest.config.ts's default `environment: 'node'` means Element is undefined for most
// test files, which only opt into jsdom individually via a per-file `// @vitest-environment
// jsdom` docblock — but setupFiles run for every test file regardless of that per-file opt-in.
if (typeof Element !== 'undefined') {
    Element.prototype.scrollIntoView = vi.fn();
}

// jsdom also has no ResizeObserver at all (unlike every real browser) — LocationsPage.tsx's
// #2037 selection-bar-height measurement effect calls `new ResizeObserver(...)` on mount, which
// throws ReferenceError there and aborts the render before LocationsPage.test.tsx's assertions
// (selection bar text, Clear button, search input, etc.) ever see a finished tree. Same
// `typeof` guard as above: setupFiles run for every test file regardless of jsdom opt-in, and
// most of them never touch the DOM at all.
if (typeof globalThis.ResizeObserver === 'undefined') {
    class ResizeObserverMock {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
}
