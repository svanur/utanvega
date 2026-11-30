// @vitest-environment jsdom
//
// #1960: covers useAdventCalendar's won-day presence check (not truthiness — the bug a plain
// `Boolean(state.won[day])` reintroduces for a correct index of 0), markWon's new index parameter,
// getCorrectIndex's accessor, and tolerance for the pre-#1960 localStorage shape (a bare `true`
// instead of a number). Follows useFavorites.test.tsx's localStorage-hook test pattern.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useAdventCalendar } from './useAdventCalendar';

const STORAGE_KEY = 'utanvega_advent_calendar_2026';

afterEach(cleanup);

beforeEach(() => {
    localStorage.clear();
});

describe('useAdventCalendar', () => {
    it('hasWon is false and getCorrectIndex is undefined for a day never won', () => {
        const { result } = renderHook(() => useAdventCalendar());

        expect(result.current.hasWon(5)).toBe(false);
        expect(result.current.getCorrectIndex(5)).toBeUndefined();
    });

    it('markWon stores the correct index, and hasWon/getCorrectIndex reflect it', () => {
        const { result } = renderHook(() => useAdventCalendar());

        act(() => {
            result.current.markWon(5, 2);
        });

        expect(result.current.hasWon(5)).toBe(true);
        expect(result.current.getCorrectIndex(5)).toBe(2);
        expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).won).toEqual({ 5: 2 });
    });

    // #1960 regression guard: `Boolean(state.won[day])` is false for 0, which would wrongly report
    // an unwon day as unwon again. `day in state.won` reports true regardless of the stored value.
    it('hasWon still reports true when the stored correct index is 0', () => {
        const { result } = renderHook(() => useAdventCalendar());

        act(() => {
            result.current.markWon(7, 0);
        });

        expect(result.current.hasWon(7)).toBe(true);
        expect(result.current.getCorrectIndex(7)).toBe(0);
    });

    it('markWon is a no-op (does not overwrite) when the day is already recorded', () => {
        const { result } = renderHook(() => useAdventCalendar());

        act(() => {
            result.current.markWon(5, 2);
        });
        act(() => {
            result.current.markWon(5, 3); // same idempotency the backend's repeat-win path relies on
        });

        expect(result.current.getCorrectIndex(5)).toBe(2);
    });

    // #1960: a day won before this shipped persisted a bare `true` instead of a number — reopening
    // it must still report "won" (presence, not shape, is what hasWon checks) but have no index to
    // reveal, rather than crash or silently coerce `true` into a bogus index.
    it('tolerates the pre-#1960 localStorage shape: hasWon is true, getCorrectIndex is undefined', () => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ email: null, won: { 3: true } }));

        const { result } = renderHook(() => useAdventCalendar());

        expect(result.current.hasWon(3)).toBe(true);
        expect(result.current.getCorrectIndex(3)).toBeUndefined();
    });

    it('recovers from malformed JSON in localStorage without throwing, falling back to an empty state', () => {
        localStorage.setItem(STORAGE_KEY, '{not valid json');

        let result: ReturnType<typeof useAdventCalendar> | undefined;
        expect(() => {
            result = renderHook(() => useAdventCalendar()).result.current;
        }).not.toThrow();

        expect(result!.hasWon(1)).toBe(false);
    });
});
