// @vitest-environment jsdom
//
// #1876: covers AdventCalendarPage's door-grid lock state, the retry-without-lockout shape of a
// wrong MCQ pick, a correct pick's localStorage persistence across a simulated reload, and the
// "share for a bonus ticket" button's win-gated visibility — the four cases called out explicitly
// in #1876's acceptance criteria for this file. Follows NewsletterPage.test.tsx's jsdom-opt-in +
// RTL + real-i18next-instance + mocked-Layout pattern.
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';

afterEach(cleanup);

// AdventCalendarPage's t() calls need a real, initialized i18next instance (react-i18next's
// useTranslation() otherwise falls back to raw keys) — initialized once with the real EN
// resources, mirroring NewsletterPage.test.tsx:25-30.
void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// NewsletterPage.test.tsx's #1645 precedent mocks out Layout: it pulls in useMediaQuery (jsdom
// has no window.matchMedia implementation, so a real Layout render throws). Mocked to a bare
// passthrough so AdventCalendarPage's own content — the thing under test — still renders.
//
// #1979: also records every prop Layout is called with (via layoutPropsSpy) so a test below
// can assert excludePromoFlags reaches Layout without needing a real PromoStrip render.
const { layoutPropsSpy } = vi.hoisted(() => ({ layoutPropsSpy: vi.fn() }));
vi.mock('../components/Layout', () => ({
    default: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) => {
        layoutPropsSpy(props);
        return <div>{children}</div>;
    },
}));

// #1945: AdventCalendarPage now also calls useFeatureFlags(), which internally fires its own
// fetch('/api/v1/features') via react-query — mocked out the same way RacesPage.test.tsx:68-70
// already does for the same hook, rather than wrapping renderPage() in a QueryClientProvider:
// a real useQuery call here would need to go through the exact same global `fetch` stub each
// test below queues with ordered mockResolvedValueOnce()s for the advent-specific endpoints,
// consuming one of those slots out of order and breaking every call-count/sequence assertion.
//
// Tester review round 3: a static `isEnabled: () => false` fixed the CI crash but left the PR's
// actual new logic (`isDoorUnlocked(day) || overrideActive`) with zero coverage — no test ever
// flipped the flag true. mockEnabledFlags is a mutable Set, toggled per-test, rather than a
// hardcoded name check — same toggleable-mock shape as CompetitionDetailPage.test.tsx:115-120 uses
// for its own event_weather_forecast-swap suite. Defaults to empty (every flag off, including
// advent_unlock_all_doors) so the existing date-based-lock tests below are unaffected.
const { mockEnabledFlags } = vi.hoisted(() => ({
    mockEnabledFlags: { current: new Set<string>() },
}));
vi.mock('../hooks/useFeatureFlags', () => ({
    useFeatureFlags: () => ({ flags: {}, loaded: true, isEnabled: (name: string) => mockEnabledFlags.current.has(name) }),
}));

import AdventCalendarPage from './AdventCalendarPage';

const STORAGE_KEY = 'utanvega_advent_calendar_2026';

function renderPage() {
    return render(
        <MemoryRouter>
            <AdventCalendarPage mode="light" onToggleMode={() => {}} />
        </MemoryRouter>,
    );
}

function doorAriaName(key: 'doorAriaOpen' | 'doorAriaWon' | 'doorAriaLocked', day: number): string {
    return (en.advent[key] as string).replace('{{day}}', String(day));
}

function mockQuestion(day: number) {
    return {
        day,
        textIs: `Spurning ${day}`,
        textEn: `Question ${day}`,
        choicesIs: ['A', 'B', 'C', 'D'],
        choicesEn: ['A', 'B', 'C', 'D'],
        linkUrl: 'https://example.com/learn-more',
        linkLabelIs: 'Sjá meira',
        linkLabelEn: 'Learn more',
    };
}

async function openDoor(day: number) {
    fireEvent.click(screen.getByRole('button', { name: doorAriaName('doorAriaOpen', day) }));
    await screen.findByText(`Question ${day}`);
}

describe('AdventCalendarPage door grid + quiz (#1876)', () => {
    beforeEach(() => {
        localStorage.clear();
        mockEnabledFlags.current = new Set();
        // Only Date is faked (not setTimeout/setInterval) so @testing-library/react's findBy*/
        // waitFor polling — which itself relies on real timers — keeps working; a plain
        // vi.useFakeTimers() with no `toFake` filter would also stub those and hang every
        // findBy*/waitFor call below.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('renders doors 1-5 open and 6-24 visibly locked on Dec 5', () => {
        renderPage();

        for (let day = 1; day <= 5; day++) {
            const btn = screen.getByRole('button', { name: doorAriaName('doorAriaOpen', day) });
            expect((btn as HTMLButtonElement).disabled).toBe(false);
        }
        for (let day = 6; day <= 24; day++) {
            const btn = screen.getByRole('button', { name: doorAriaName('doorAriaLocked', day) });
            expect((btn as HTMLButtonElement).disabled).toBe(true);
        }
    });

    it('a wrong pick disables only that choice; the other three stay pickable, with no lockout', async () => {
        const fetchSpy = vi.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }) // GET /advent/1
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: false }) }) // POST /advent/answer (1st pick)
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: false }) }); // POST /advent/answer (retry)
        vi.stubGlobal('fetch', fetchSpy);

        renderPage();
        await openDoor(1);

        fireEvent.change(screen.getByLabelText(en.advent.emailLabel), { target: { value: 'runner@example.com' } });

        const choices = screen.getAllByRole('button', { name: /^[ABCD]$/ });
        fireEvent.click(choices[0]);

        await waitFor(() => expect((choices[0] as HTMLButtonElement).disabled).toBe(true));
        expect((choices[1] as HTMLButtonElement).disabled).toBe(false);
        expect((choices[2] as HTMLButtonElement).disabled).toBe(false);
        expect((choices[3] as HTMLButtonElement).disabled).toBe(false);

        // Retry is immediate — picking a still-enabled choice doesn't error or get blocked.
        fireEvent.click(choices[1]);
        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        expect((choices[1] as HTMLButtonElement).disabled).toBe(true);
        expect((choices[2] as HTMLButtonElement).disabled).toBe(false);
        expect((choices[3] as HTMLButtonElement).disabled).toBe(false);
    });

    it('a correct pick marks the day won, persists to localStorage, and survives reload', async () => {
        const fetchSpy = vi.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }) // GET /advent/1
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: true, correctIndex: 0 }) }); // POST /advent/answer
        vi.stubGlobal('fetch', fetchSpy);

        renderPage();
        await openDoor(1);

        fireEvent.change(screen.getByLabelText(en.advent.emailLabel), { target: { value: 'runner@example.com' } });
        const choices = screen.getAllByRole('button', { name: /^[ABCD]$/ });
        fireEvent.click(choices[0]);

        await screen.findByText(en.advent.correctTitle);
        expect(screen.getByRole('link', { name: 'Learn more' })).not.toBeNull();

        const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
        expect(stored.won['1']).toBe(0); // #1960: stores the correct index, not a bare `true`
        expect(stored.email).toBe('runner@example.com');

        // Simulate a page reload: unmount and render a fresh instance — state is gone, only
        // localStorage survives, same as a real browser refresh.
        cleanup();
        renderPage();

        const reloadedDoor = screen.getByRole('button', { name: doorAriaName('doorAriaWon', 1) });
        expect(reloadedDoor).not.toBeNull();
    });

    it('hides "share for a bonus ticket" until the day is won, then shows it and calls POST /advent/share', async () => {
        const fetchSpy = vi.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }) // GET /advent/1
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: true }) }) // POST /advent/answer
            .mockResolvedValueOnce({ ok: true, json: async () => ({ granted: true }) }); // POST /advent/share
        vi.stubGlobal('fetch', fetchSpy);
        // jsdom has no navigator.share — the else-branch opens a Facebook intent via window.open,
        // which this suppresses so the test doesn't depend on jsdom's "not implemented" stub.
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

        renderPage();
        await openDoor(1);

        expect(screen.queryByRole('button', { name: en.advent.shareButton })).toBeNull();

        fireEvent.change(screen.getByLabelText(en.advent.emailLabel), { target: { value: 'runner@example.com' } });
        const choices = screen.getAllByRole('button', { name: /^[ABCD]$/ });
        fireEvent.click(choices[0]);

        const shareButton = await screen.findByRole('button', { name: en.advent.shareButton });
        fireEvent.click(shareButton);

        await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        const shareCall = fetchSpy.mock.calls[2];
        expect(shareCall[0]).toContain('/api/v1/advent/share');
        expect(JSON.parse(shareCall[1].body)).toEqual({ day: 1, email: 'runner@example.com' });

        openSpy.mockRestore();
    });

    // #1945 (Tester round 3): the staging-only override unlocks every door regardless of real
    // date, but a day already won still takes precedence and renders CheckIcon, not the day number.
    it('advent_unlock_all_doors override unlocks every door, but a won day still shows CheckIcon', () => {
        mockEnabledFlags.current = new Set(['advent_unlock_all_doors']);
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ email: null, won: { 3: true } }));

        renderPage();

        const wonDoor = screen.getByRole('button', { name: doorAriaName('doorAriaWon', 3) });
        expect(wonDoor.querySelector('[data-testid="CheckIcon"]')).not.toBeNull();
        expect((wonDoor as HTMLButtonElement).disabled).toBe(false);

        for (let day = 1; day <= 24; day++) {
            if (day === 3) continue; // the won day, asserted separately above
            const btn = screen.getByRole('button', { name: doorAriaName('doorAriaOpen', day) });
            expect((btn as HTMLButtonElement).disabled).toBe(false);
            expect(btn.querySelector('[data-testid="LockIcon"]')).toBeNull();
        }
    });

    // #1882 review follow-up: a failed GET was cached as `questions[day] = null` forever, so
    // reopening the door after a network error never retried (handleDoorClick only re-fetches
    // `if (!(day in questions))`). The retry button bypasses that cache check directly.
    it('shows a retry button on load failure, and retrying re-fetches the question', async () => {
        const fetchSpy = vi.fn()
            .mockRejectedValueOnce(new Error('network down')) // GET /advent/1 (first open)
            .mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }); // GET /advent/1 (retry)
        vi.stubGlobal('fetch', fetchSpy);

        renderPage();
        fireEvent.click(screen.getByRole('button', { name: doorAriaName('doorAriaOpen', 1) }));

        const retryButton = await screen.findByRole('button', { name: en.advent.retry });
        expect(screen.getByText(en.advent.loadError)).not.toBeNull();

        fireEvent.click(retryButton);

        await screen.findByText('Question 1');
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
});

describe('AdventCalendarPage door dialog polish (#1960)', () => {
    beforeEach(() => {
        localStorage.clear();
        mockEnabledFlags.current = new Set();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('titles the dialog with the date, not "Day N"', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(3) }));

        renderPage();
        await openDoor(3);

        expect(screen.getByText('December 3')).not.toBeNull();
        expect(screen.queryByText('Day 3')).toBeNull();
    });

    it('renders the email field above the question text when no email is stored yet', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }));

        renderPage();
        await openDoor(1);

        const dialog = screen.getByRole('dialog');
        const emailLabelPos = dialog.textContent!.indexOf(en.advent.emailLabel);
        const questionPos = dialog.textContent!.indexOf('Question 1');
        expect(emailLabelPos).toBeGreaterThanOrEqual(0);
        expect(questionPos).toBeGreaterThan(emailLabelPos);
    });

    it('shows a "learn more" link on the unanswered door, below the answer choices', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }));

        renderPage();
        await openDoor(1);

        const dialog = screen.getByRole('dialog');
        expect(screen.getByRole('link', { name: 'Learn more' })).not.toBeNull();
        const lastChoicePos = dialog.textContent!.lastIndexOf('D');
        const linkPos = dialog.textContent!.indexOf('Learn more');
        expect(linkPos).toBeGreaterThan(lastChoicePos);
    });

    it('shows a red wrong-answer message in addition to the existing per-button styling', async () => {
        const fetchSpy = vi.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }) // GET /advent/1
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: false }) }); // POST /advent/answer
        vi.stubGlobal('fetch', fetchSpy);

        renderPage();
        await openDoor(1);

        fireEvent.change(screen.getByLabelText(en.advent.emailLabel), { target: { value: 'runner@example.com' } });
        const choices = screen.getAllByRole('button', { name: /^[ABCD]$/ });
        fireEvent.click(choices[0]);

        await screen.findByText(en.advent.wrongAnswer);
        expect((choices[0] as HTMLButtonElement).disabled).toBe(true); // existing styling untouched
    });

    it('a fresh win shows the question text and the correct answer above "Hárrétt!"', async () => {
        const question = {
            day: 1,
            textIs: 'Spurning 1',
            textEn: 'What is the capital of Iceland?',
            choicesIs: ['Alpha', 'Beta', 'Gamma', 'Delta'],
            choicesEn: ['Alpha', 'Beta', 'Gamma', 'Delta'],
            linkUrl: 'https://example.com/learn-more',
            linkLabelIs: 'Sjá meira',
            linkLabelEn: 'Learn more',
        };
        const fetchSpy = vi.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => question }) // GET /advent/1
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: true, correctIndex: 2 }) }); // POST /advent/answer
        vi.stubGlobal('fetch', fetchSpy);

        renderPage();
        fireEvent.click(screen.getByRole('button', { name: doorAriaName('doorAriaOpen', 1) }));
        await screen.findByText('What is the capital of Iceland?');

        fireEvent.change(screen.getByLabelText(en.advent.emailLabel), { target: { value: 'runner@example.com' } });
        const choices = screen.getAllByRole('button', { name: /^(Alpha|Beta|Gamma|Delta)$/ });
        fireEvent.click(choices[0]);

        await screen.findByText(en.advent.correctTitle);
        const dialog = screen.getByRole('dialog');
        const questionPos = dialog.textContent!.indexOf('What is the capital of Iceland?');
        const answerPos = dialog.textContent!.indexOf('Gamma'); // choicesEn[2]
        const titlePos = dialog.textContent!.indexOf(en.advent.correctTitle);
        expect(questionPos).toBeGreaterThanOrEqual(0);
        expect(answerPos).toBeGreaterThan(questionPos);
        expect(titlePos).toBeGreaterThan(answerPos);
    });

    // #1960 AC: a day won before this shipped (bare `true` in localStorage, no stored index)
    // reopens showing "Hárrétt!" but omits the correct-answer line — no crash, no `undefined`.
    // #1966: the "learn more" link previously rendered with the same `variant="outlined"` +
    // primary color as the quiz's own answer-choice buttons, with no divider between them —
    // a quiz-taker could mistake the link for a 5th choice. Both dialog states (unanswered and
    // won) must now show a divider above the link, and the link's variant/color must differ
    // from the answer-choice buttons' outlined-primary styling.
    it('separates the "learn more" link from the answer choices with a divider and distinct styling (unanswered)', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }));

        renderPage();
        await openDoor(1);

        const dialog = screen.getByRole('dialog');
        expect(dialog.querySelectorAll('hr').length).toBeGreaterThan(0);

        const learnMoreLink = screen.getByRole('link', { name: 'Learn more' });
        expect(learnMoreLink.className).toContain('MuiButton-text');
        expect(learnMoreLink.className).not.toContain('MuiButton-outlined');

        const choices = screen.getAllByRole('button', { name: /^[ABCD]$/ });
        for (const choice of choices) {
            expect(choice.className).toContain('MuiButton-outlined');
            expect(choice.className).toContain('MuiButton-colorPrimary');
        }
        expect(learnMoreLink.className).not.toContain('MuiButton-colorPrimary');
    });

    it('separates the "learn more" link from the "Hárrétt!" panel with a divider and distinct styling (won)', async () => {
        const fetchSpy = vi.fn()
            .mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }) // GET /advent/1
            .mockResolvedValueOnce({ ok: true, json: async () => ({ isCorrect: true, correctIndex: 0 }) }); // POST /advent/answer
        vi.stubGlobal('fetch', fetchSpy);

        renderPage();
        await openDoor(1);

        fireEvent.change(screen.getByLabelText(en.advent.emailLabel), { target: { value: 'runner@example.com' } });
        const choices = screen.getAllByRole('button', { name: /^[ABCD]$/ });
        fireEvent.click(choices[0]);

        await screen.findByText(en.advent.correctTitle);
        const dialog = screen.getByRole('dialog');
        expect(dialog.querySelectorAll('hr').length).toBeGreaterThan(0);

        const learnMoreLink = screen.getByRole('link', { name: 'Learn more' });
        expect(learnMoreLink.className).toContain('MuiButton-text');
        expect(learnMoreLink.className).not.toContain('MuiButton-outlined');

        const shareButton = screen.getByRole('button', { name: en.advent.shareButton });
        expect(shareButton.className).toContain('MuiButton-contained');
    });

    it('a pre-#1960 win (old localStorage shape) shows "Hárrétt!" but omits the correct-answer line', async () => {
        localStorage.setItem(
            'utanvega_advent_calendar_2026',
            JSON.stringify({ email: 'runner@example.com', won: { 1: true } }),
        );
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => mockQuestion(1) }));

        expect(() => renderPage()).not.toThrow();
        fireEvent.click(screen.getByRole('button', { name: doorAriaName('doorAriaWon', 1) }));

        await screen.findByText(en.advent.correctTitle);
        expect(screen.getByText('Question 1')).not.toBeNull();
        // None of the four choice texts are used anywhere else in the won branch's copy — their
        // absence here is exactly "the reveal line was omitted", not a false negative.
        for (const choice of ['A', 'B', 'C', 'D']) {
            expect(screen.queryByText(choice)).toBeNull();
        }
    });
});

// #1979: the jolaleikur rotation slot (ad_top_promo_4) links to this very page, so PromoStrip's
// small banner would be a self-link here — this page renders a big banner inline instead and
// tells Layout to drop ad_top_promo_4 from the top PromoStrip's rotation pool.
describe('AdventCalendarPage big banner (#1979)', () => {
    beforeEach(() => {
        localStorage.clear();
        mockEnabledFlags.current = new Set();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('renders the big banner image directly in page content, not via PromoStrip', () => {
        renderPage();

        const banner = screen.getByRole('img', { name: en.advent.pageTitle });
        expect(banner.getAttribute('src')).toBe('/sponsors/joladagatal-2026-banner-big.jpg');
    });

    it('passes excludePromoFlags={["ad_top_promo_4"]} to Layout', () => {
        renderPage();

        expect(layoutPropsSpy).toHaveBeenCalledWith(
            expect.objectContaining({ excludePromoFlags: ['ad_top_promo_4'] }),
        );
    });
});
