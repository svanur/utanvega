import { describe, it, expect } from 'vitest';
import { getActivityTheme, wrapText, drawRoundRect } from './cardCanvas';

// Minimal CanvasRenderingContext2D stand-in — measureText is the only method wrapText/drawRoundRect
// need, modelled as "1px per character" so width budgets are easy to reason about in assertions.
function fakeCtx(): CanvasRenderingContext2D {
    const calls: string[] = [];
    return {
        measureText: (text: string) => ({ width: text.length } as TextMetrics),
        beginPath: () => calls.push('beginPath'),
        moveTo: () => {},
        lineTo: () => {},
        quadraticCurveTo: () => {},
        closePath: () => {},
    } as unknown as CanvasRenderingContext2D;
}

describe('getActivityTheme', () => {
    it('returns a distinct theme per known activity type', () => {
        const types = ['TrailRunning', 'Running', 'Hiking', 'Cycling', undefined];
        const lightThemes = types.map(t => getActivityTheme(t, false));
        const accents = lightThemes.map(theme => theme.accent);
        expect(new Set(accents).size).toBe(types.length);
    });

    it('returns a different palette for dark mode than light mode', () => {
        const light = getActivityTheme('TrailRunning', false);
        const dark = getActivityTheme('TrailRunning', true);
        expect(dark.bgFrom).not.toBe(light.bgFrom);
        expect(dark.textColor).not.toBe(light.textColor);
    });

    it('falls back to the default theme for an unknown activity type', () => {
        const unknown = getActivityTheme('SomeFutureActivity', false);
        const fallback = getActivityTheme(undefined, false);
        expect(unknown).toEqual(fallback);
    });
});

describe('wrapText', () => {
    it('keeps short text on a single line', () => {
        const ctx = fakeCtx();
        expect(wrapText(ctx, 'short', 100)).toEqual(['short']);
    });

    it('wraps onto multiple lines once the width budget is exceeded', () => {
        const ctx = fakeCtx();
        // Each word is 4 chars (= 4px under the fake 1px/char metric) plus a joining space.
        const lines = wrapText(ctx, 'aaaa bbbb cccc', 9);
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.join(' ')).toBe('aaaa bbbb cccc');
    });

    it('never returns an empty array, even for empty input', () => {
        const ctx = fakeCtx();
        expect(wrapText(ctx, '', 100)).toEqual(['']);
    });
});

describe('drawRoundRect', () => {
    it('does not throw when given a minimal canvas context', () => {
        const ctx = fakeCtx();
        expect(() => drawRoundRect(ctx, 0, 0, 100, 50, 8)).not.toThrow();
    });
});
