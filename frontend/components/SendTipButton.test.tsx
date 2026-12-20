// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import SendTipButton from './SendTipButton';

// #2123: html2canvas(document.body, ...) is real and unmocked by default, which is CPU/DOM-heavy
// under jsdom (SendTipButton.tsx:45-58, 81-91) — not worth exercising for real in a unit test, and
// it was serializing the whole 62-file suite (vitest.config.ts's now-removed `fileParallelism:
// false`) to avoid cross-file CPU contention tipping it over vitest's default testTimeout. Stubbed
// the same way og-image.test.ts stubs @vercel/og's ImageResponse: swap the real rasterizer for a
// trivial resolved value, since only the state transitions around capture (not pixel output)
// are under test here.
//
// vi.mock() factories are hoisted above every other statement in this file (og-image.test.ts's
// comment explains why), so the mock fn itself is exposed via vi.hoisted — this lets the
// "mock actually intercepts" test below assert directly on call count/args, rather than only
// inferring interception indirectly from the screenshot preview's src.
const { mockHtml2Canvas } = vi.hoisted(() => ({
    mockHtml2Canvas: vi.fn().mockResolvedValue({
        toDataURL: () => 'data:image/jpeg;base64,mockScreenshot',
    }),
}));
vi.mock('html2canvas', () => ({ default: mockHtml2Canvas }));

// Mirrors EventTrailLegend.test.tsx's setup — real i18next so t(...) interpolates for real.
afterEach(cleanup);
void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

const PLACEHOLDER = 'Suggest a correction, additional information, or other feedback...';
const SENT_MESSAGE = 'Thank you! Your tip has been sent.';
// MUI's Tooltip clones the Button and overwrites its accessible name with the
// tooltip title — the toggle button's accessible name is tip.tooltip, not tip.button.
const TOGGLE_BUTTON_NAME = 'Suggest a correction, additional info, or other feedback';

// The close "x" is an icon-only IconButton with no aria-label, so it has no accessible
// name to query by — find it via its CloseIcon child instead.
function closeButton(): HTMLElement {
    const icon = document.querySelector('[data-testid="CloseIcon"]');
    if (!icon) throw new Error('CloseIcon not found');
    return icon.closest('button') as HTMLElement;
}

// #1924: handleClose() used to hard-code setOpen(false), so the inline call site
// (SendCommentsPage) lost its form permanently after one successful send — nothing
// else can set `open` back to true without `inline`'s toggle button, which never renders.
describe('SendTipButton (#1924)', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    });

    it('inline: closing the post-send success state reopens the form immediately, empty and idle', async () => {
        render(<SendTipButton type="event" inline />);

        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'first comment' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());

        // Form must still be visible (not collapsed) — just reset to a fresh, empty state.
        const reopenedInput = await screen.findByPlaceholderText(PLACEHOLDER) as HTMLInputElement;
        expect(reopenedInput.value).toBe('');
    });

    it('inline: a second comment can be composed and sent right after the first, no reload', async () => {
        render(<SendTipButton type="event" inline />);

        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'first comment' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton()); // close "x" reopens the inline form

        const input = await screen.findByPlaceholderText(PLACEHOLDER);
        fireEvent.change(input, { target: { value: 'second comment' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());
        expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it('non-inline: closing the post-send success state resets state and collapses; the toggle button reopens it', async () => {
        render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'a tip' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());

        // Collapsed: status/mode reset, so the "sent" branch is gone — unlike the inline case,
        // nothing but the toggle button can bring the form back (it is not auto-visible again).
        expect(screen.queryByText(SENT_MESSAGE)).toBeNull();

        // Toggle button still reopens it, and a fresh submission still works — proving `open`
        // actually flipped back to true rather than the form having been left permanently stuck.
        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'a second tip' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());
        expect(global.fetch).toHaveBeenCalledTimes(2);
    });
});

// #1928: handleClose() used to hard-reset mode to 'simple' and clear name/email on every
// close, so a detailed-mode report lost its detailed fields (and dropped back to simple) the
// moment it reopened after a send. Mode and category/name/email should now survive a
// close+reopen; only message/stepsToReproduce/screenshot state should still reset.
describe('SendTipButton (#1928)', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    });

    const CATEGORY_LABEL = 'Category';
    const NAME_LABEL = 'Your name (optional)';
    const EMAIL_LABEL = 'Your email (optional)';
    const STEPS_LABEL = 'Steps to reproduce';
    const MODE_SIMPLE_NAME = 'Quick tip';
    const MODE_DETAILED_NAME = 'Detailed report';

    // #2123 review round 1: the tester's blocking report was that the mock might not actually be
    // intercepting (real html2canvas running against jsdom, with captureScreenshot's try/catch
    // silently swallowing the resulting "not implemented" failure and returning null — a failure
    // mode the other tests here can't distinguish from a working mock, since they never assert on
    // screenshotDataUrl's actual content). This asserts directly on what the tester asked for:
    // the mocked fn was called (not the real module), with the exact args captureScreenshot
    // passes, its distinguishable stub return made it all the way into the rendered <img>, and no
    // jsdom "not implemented" errors (which console.error, not throw) were logged along the way.
    it('switching to detailed mode calls the mocked html2canvas, not the real one', async () => {
        // #2125: inline mounts now also call captureScreenshot() on mount (see below), so by the
        // time this test runs, earlier inline-mount tests in this file may have already bumped
        // mockHtml2Canvas's call count. Clear it first — this test is about the toggle path
        // specifically, not about being first in the file to ever touch the mock.
        mockHtml2Canvas.mockClear();
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.click(screen.getByRole('button', { name: MODE_DETAILED_NAME }));

        const img = await screen.findByAltText('Page screenshot') as HTMLImageElement;
        expect(img.src).toBe('data:image/jpeg;base64,mockScreenshot');
        expect(mockHtml2Canvas).toHaveBeenCalledTimes(1);
        expect(mockHtml2Canvas).toHaveBeenCalledWith(document.body, {
            scale: 0.5,
            useCORS: true,
            logging: false,
            allowTaint: true,
        });
        // The real html2canvas dist code calls window.scrollTo/getComputedStyle in ways jsdom
        // reports as "not implemented" via console.error rather than a thrown exception — this
        // is the tester's exact symptom, so its absence is the proof the real module never ran.
        expect(consoleErrorSpy).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
    });

    // #2125: inline mounts start directly in 'detailed' mode (skipping the toggle button
    // entirely), so switchToDetailed() — the only place that called captureScreenshot() — was
    // never reached for them. The include/exclude chip and preview below rendered only once a
    // screenshot existed, so an inline-mounted detailed report never had one to offer.
    it('inline: mounting directly in detailed mode captures a screenshot on its own, with no toggle click', async () => {
        // mockHtml2Canvas is shared across every test in this file (vi.mock is module-scoped,
        // not per-test) — clear it first so "exactly once" below reflects only this mount, not
        // calls left over from an earlier test's switchToDetailed().
        mockHtml2Canvas.mockClear();
        render(<SendTipButton type="event" inline />);

        const img = await screen.findByAltText('Page screenshot') as HTMLImageElement;
        expect(img.src).toBe('data:image/jpeg;base64,mockScreenshot');
        expect(mockHtml2Canvas).toHaveBeenCalledTimes(1);
    });

    it('inline: detailed mode persists across a send+close+reopen', async () => {
        render(<SendTipButton type="event" inline />);

        // inline starts in detailed mode already; send once to reach the "sent" state.
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'first comment' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());

        await screen.findByPlaceholderText(PLACEHOLDER);
        // MUI duplicates the InputLabel text into the OutlinedInput's notch legend, so
        // "Category" is never a unique text node — assert presence via getAllByText instead.
        expect(screen.getAllByText(CATEGORY_LABEL).length).toBeGreaterThan(0);
        expect(screen.getByLabelText(STEPS_LABEL)).not.toBeNull();
    });

    it('inline: simple mode persists across a send+close+reopen (no regression)', async () => {
        render(<SendTipButton type="event" inline />);

        // Switch to simple first, since inline starts in detailed.
        fireEvent.click(screen.getByRole('button', { name: MODE_SIMPLE_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'first comment' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());

        await screen.findByPlaceholderText(PLACEHOLDER);
        expect(screen.queryAllByText(CATEGORY_LABEL).length).toBe(0);
        expect(screen.queryByLabelText(STEPS_LABEL)).toBeNull();
    });

    it('non-inline: detailed mode persists across a send+close+reopen', async () => {
        render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.click(screen.getByRole('button', { name: MODE_DETAILED_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'a tip' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());
        expect(screen.queryByText(SENT_MESSAGE)).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));

        await screen.findByPlaceholderText(PLACEHOLDER);
        // MUI duplicates the InputLabel text into the OutlinedInput's notch legend, so
        // "Category" is never a unique text node — assert presence via getAllByText instead.
        expect(screen.getAllByText(CATEGORY_LABEL).length).toBeGreaterThan(0);
        expect(screen.getByLabelText(STEPS_LABEL)).not.toBeNull();
    });

    it('non-inline: simple mode persists across a send+close+reopen (no regression)', async () => {
        render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'a tip' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());
        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));

        await screen.findByPlaceholderText(PLACEHOLDER);
        expect(screen.queryAllByText(CATEGORY_LABEL).length).toBe(0);
        expect(screen.queryByLabelText(STEPS_LABEL)).toBeNull();
    });

    it('detailed send+close+reopen: category/name/email persist, steps/message reset', async () => {
        render(<SendTipButton type="event" inline />);

        // MUI Select: open via mousedown on the combobox, pick the option from the listbox.
        // #1930: InputLabel/Select now carry a matching id/labelId, so the combobox has its
        // own accessible name — query by it rather than relying on "only one combobox".
        fireEvent.mouseDown(screen.getByRole('combobox', { name: CATEGORY_LABEL }));
        fireEvent.click(screen.getByRole('option', { name: 'Suggestion' }));

        const nameInput = screen.getByLabelText(NAME_LABEL) as HTMLInputElement;
        const emailInput = screen.getByLabelText(EMAIL_LABEL) as HTMLInputElement;
        fireEvent.change(nameInput, { target: { value: 'Jón' } });
        fireEvent.change(emailInput, { target: { value: 'jon@example.com' } });
        fireEvent.change(screen.getByLabelText(STEPS_LABEL), { target: { value: 'clicked the button' } });
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'a detailed tip' } });

        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());

        const reopenedName = await screen.findByLabelText(NAME_LABEL) as HTMLInputElement;
        const reopenedEmail = screen.getByLabelText(EMAIL_LABEL) as HTMLInputElement;
        const reopenedMessage = screen.getByPlaceholderText(PLACEHOLDER) as HTMLInputElement;
        const reopenedSteps = screen.getByLabelText(STEPS_LABEL) as HTMLInputElement;

        expect(screen.getByRole('combobox', { name: CATEGORY_LABEL }).textContent).toContain('Suggestion');
        expect(reopenedName.value).toBe('Jón');
        expect(reopenedEmail.value).toBe('jon@example.com');
        expect(reopenedMessage.value).toBe('');
        expect(reopenedSteps.value).toBe('');
        // #2127: the old screenshot is dropped on close (it's of the pre-close page state) and
        // a fresh one is re-captured once the form reopens in the same 'detailed' mode it was
        // in before — see the dedicated #2127 describe block below for the full cycle.
        await screen.findByAltText('Page screenshot');
    });
});

// #2127: switchToDetailed()'s old guard (`if (mode === 'detailed') return`) and the inline
// mount effect's old `[inline]` deps both only fire on an actual mode *change* or a mount —
// neither of which a close+reopen is, since #1928 made mode persist across it. So a reopened
// detailed-mode form (either path) kept its screenshot cleared by handleClose() forever, with
// nothing left to re-trigger capture. Both paths now share one capture effect keyed on a
// screenshotTaken flag that handleClose() resets, so clearing it is itself the re-trigger.
describe('SendTipButton (#2127)', () => {
    const MODE_DETAILED_NAME = 'Detailed report';

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    });

    it('non-inline: screenshot is re-captured after a send+close+reopen cycle', async () => {
        mockHtml2Canvas.mockClear();
        render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.click(screen.getByRole('button', { name: MODE_DETAILED_NAME }));
        await screen.findByAltText('Page screenshot');
        expect(mockHtml2Canvas).toHaveBeenCalledTimes(1);

        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'a tip' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());
        // Cleared immediately on close, same as the #1928 test above.
        expect(screen.queryByAltText('Page screenshot')).toBeNull();

        // Reopen via the toggle button. Mode is already 'detailed' from before the close (per
        // #1928), so re-clicking "Detailed report" isn't an option here — MUI's exclusive
        // ToggleButtonGroup deselects (fires v=null) rather than re-firing the same value on a
        // click of the already-selected button. The fix must not depend on that click happening.
        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));

        await screen.findByAltText('Page screenshot');
        expect(mockHtml2Canvas).toHaveBeenCalledTimes(2);
    });

    it('inline: screenshot is re-captured after a send+close+reopen cycle', async () => {
        mockHtml2Canvas.mockClear();
        render(<SendTipButton type="event" inline />);

        await screen.findByAltText('Page screenshot');
        expect(mockHtml2Canvas).toHaveBeenCalledTimes(1);

        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'first comment' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText(SENT_MESSAGE)).not.toBeNull());

        fireEvent.click(closeButton());
        // Inline never collapses (handleClose() does setOpen(inline), i.e. stays true) — this
        // is the close+reopen for the inline path, with no separate reopen step to trigger.
        expect(screen.queryByAltText('Page screenshot')).toBeNull();

        await screen.findByAltText('Page screenshot');
        expect(mockHtml2Canvas).toHaveBeenCalledTimes(2);
    });
});

// #2129: the effect above has no sequencing guard on its captureScreenshot().then() — a close+
// reopen while a capture is still in flight starts a second, overlapping call, and whichever
// .then() runs last always wins, even if it belongs to the stale (first) capture. This drives
// that exact ordering directly, bypassing close/reopen timing: start capture one, start capture
// two before capture one resolves, resolve capture two first, then resolve capture one last —
// and asserts the final screenshot is still capture two's (the fresher one), not capture one's.
describe('SendTipButton (#2129)', () => {
    const MODE_DETAILED_NAME = 'Detailed report';

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    });

    it('a stale capture resolving after a fresher one does not clobber the fresher screenshot', async () => {
        mockHtml2Canvas.mockClear();

        let resolveFirst!: (canvas: { toDataURL: () => string }) => void;
        let resolveSecond!: (canvas: { toDataURL: () => string }) => void;
        const firstCapture = new Promise<{ toDataURL: () => string }>(resolve => { resolveFirst = resolve; });
        const secondCapture = new Promise<{ toDataURL: () => string }>(resolve => { resolveSecond = resolve; });
        mockHtml2Canvas.mockImplementationOnce(() => firstCapture);
        mockHtml2Canvas.mockImplementationOnce(() => secondCapture);

        render(<SendTipButton type="event" />);

        // First capture: toggle into detailed mode. captureScreenshot() is now in flight, with
        // mockHtml2Canvas's promise not yet resolved — no screenshot <img> exists yet.
        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.click(screen.getByRole('button', { name: MODE_DETAILED_NAME }));
        // captureScreenshot() awaits a dynamic import() before calling html2canvas, so the call
        // lands a tick after the click, not synchronously within it.
        await waitFor(() => expect(mockHtml2Canvas).toHaveBeenCalledTimes(1));
        expect(screen.queryByAltText('Page screenshot')).toBeNull();

        // Close+reopen while the first capture is still unresolved — screenshotTaken resets to
        // false and mode stays 'detailed', so the effect re-fires and starts a second capture
        // before the first has resolved at all.
        fireEvent.click(closeButton());
        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        await waitFor(() => expect(mockHtml2Canvas).toHaveBeenCalledTimes(2));

        // Second (fresher) capture resolves first.
        resolveSecond({ toDataURL: () => 'data:image/jpeg;base64,secondFresh' });
        const img = await screen.findByAltText('Page screenshot') as HTMLImageElement;
        expect(img.src).toBe('data:image/jpeg;base64,secondFresh');

        // First (stale) capture resolves last, after the fresher one already landed — it must
        // not overwrite screenshotDataUrl with its own, now-outdated result.
        resolveFirst({ toDataURL: () => 'data:image/jpeg;base64,firstStale' });
        // Flush the stale .then() microtask before asserting nothing changed.
        await Promise.resolve();
        await Promise.resolve();
        expect((screen.getByAltText('Page screenshot') as HTMLImageElement).src)
            .toBe('data:image/jpeg;base64,secondFresh');
    });
});

// #2131: the capture effect's .then() checked captureGenerationRef (#2129) but nothing else —
// if the component unmounts while captureScreenshot() is still in flight (user navigates away
// mid-capture), its eventual resolution called setScreenshotDataUrl/setStatus on an unmounted
// component, which React reports via a "set state on unmounted component" console.error. This
// unmounts mid-capture, resolves afterward, and asserts neither that warning nor any thrown
// error occurs.
describe('SendTipButton (#2131)', () => {
    const MODE_DETAILED_NAME = 'Detailed report';

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    });

    it('unmounting while captureScreenshot() is in flight does not warn or throw on resolution', async () => {
        mockHtml2Canvas.mockClear();

        let resolveCapture!: (canvas: { toDataURL: () => string }) => void;
        const pendingCapture = new Promise<{ toDataURL: () => string }>(resolve => { resolveCapture = resolve; });
        mockHtml2Canvas.mockImplementationOnce(() => pendingCapture);

        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { unmount } = render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.click(screen.getByRole('button', { name: MODE_DETAILED_NAME }));
        // captureScreenshot() awaits a dynamic import() before calling html2canvas, so the call
        // lands a tick after the click, not synchronously within it.
        await waitFor(() => expect(mockHtml2Canvas).toHaveBeenCalledTimes(1));
        expect(screen.queryByAltText('Page screenshot')).toBeNull();

        // Unmount while the capture is still unresolved — mirrors navigating away mid-capture.
        unmount();

        // Resolve after unmount. Without the isMountedRef guard, this would call
        // setScreenshotDataUrl/setStatus on the unmounted component.
        expect(() => resolveCapture({ toDataURL: () => 'data:image/jpeg;base64,tooLate' })).not.toThrow();
        // Flush the .then() microtask so the (guarded) state-update attempt actually runs.
        await Promise.resolve();
        await Promise.resolve();

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
    });
});

// #2133: handleSend() had the same gap #2131 fixed in the capture effect's .then() — it awaited
// fetch() but never checked isMountedRef before its post-await setStatus('sent')/setMessage('')
// and setStatus('error') branches. If the component unmounts while that fetch is still in
// flight (navigating away right after hitting Send), the eventual resolution/rejection called
// setState on an unmounted component, which React reports via the same console.error as #2131.
describe('SendTipButton (#2133)', () => {
    it('unmounting while handleSend()\'s fetch is in flight does not warn or throw on resolve', async () => {
        let resolveFetch!: (value: { ok: boolean }) => void;
        const pendingFetch = new Promise<{ ok: boolean }>(resolve => { resolveFetch = resolve; });
        vi.stubGlobal('fetch', vi.fn().mockReturnValue(pendingFetch));

        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { unmount } = render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'unmount mid-send' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        // Unmount while the fetch is still unresolved — mirrors navigating away right after Send.
        unmount();

        // Resolve after unmount. Without the isMountedRef guard, this would call
        // setStatus('sent')/setMessage('') on the unmounted component.
        expect(() => resolveFetch({ ok: true })).not.toThrow();
        // Flush the awaited fetch's continuation so the (guarded) state-update attempt runs.
        await Promise.resolve();
        await Promise.resolve();

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
    });

    it('unmounting while handleSend()\'s fetch is in flight does not warn or throw on reject', async () => {
        let rejectFetch!: (reason: unknown) => void;
        const pendingFetch = new Promise<{ ok: boolean }>((_resolve, reject) => { rejectFetch = reject; });
        vi.stubGlobal('fetch', vi.fn().mockReturnValue(pendingFetch));

        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { unmount } = render(<SendTipButton type="event" />);

        fireEvent.click(screen.getByRole('button', { name: TOGGLE_BUTTON_NAME }));
        fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: 'unmount mid-send error' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        unmount();

        // Without the isMountedRef guard, this would call setStatus('error') on the
        // unmounted component.
        expect(() => rejectFetch(new Error('network down'))).not.toThrow();
        await Promise.resolve();
        await Promise.resolve();

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
    });
});
