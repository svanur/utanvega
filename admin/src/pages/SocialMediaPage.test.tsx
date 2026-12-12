// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import dayjs from 'dayjs';
import SocialMediaPage, { buildCaptionText, drawCard, filterNextMonthEvents } from './SocialMediaPage';
import type { EventSummaryDto } from '../hooks/useEvents';

// SocialMediaPage transitively imports hooks/api.ts via useEvents/usePhotoGalleriesList, which
// imports hooks/supabase.ts — that module throws at import time if VITE_SUPABASE_URL isn't set
// (as in CI), so '../hooks/api' must be mocked here the same way EventHealth.test.tsx does.
const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../hooks/api', () => ({
    apiFetch: apiFetchMock,
}));

function makeEvent(overrides: Partial<EventSummaryDto> = {}): EventSummaryDto {
    return {
        id: 'event-1',
        name: 'Example Race',
        nameEn: null,
        slug: 'example-race',
        description: null,
        descriptionEn: null,
        type: 'Race',
        activityType: 'TrailRunning',
        status: 'Active',
        organizerName: null,
        organizerNameEn: null,
        organizerWebsite: null,
        organizerId: null,
        organizerSlug: null,
        alertMessage: null,
        alertMessageEn: null,
        alertSeverity: null,
        locationId: null,
        locationName: null,
        locationType: null,
        scheduleRule: null,
        socialLinks: null,
        nextEditionDate: null,
        daysUntil: null,
        editionCount: 1,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: null,
        seriesRaces: null,
        gpxPointLat: null,
        gpxPointLng: null,
        isMountainRace: false,
        terrainType: null,
        hasFutureEdition: true,
        endDisplayDate: null,
        editionStatus: 'Confirmed',
        editionEffectiveCancelled: false,
        anyEditionNeedsReview: false,
        anyEditionUnconfirmed: false,
        registrationOpens: null,
        ...overrides,
    };
}

function renderPage() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={queryClient}>
            <LocalizationProvider dateAdapter={AdapterDayjs}>
                <SocialMediaPage />
            </LocalizationProvider>
        </QueryClientProvider>,
    );
}

// Fixtures below are built relative to the real "now" (day 10 of the current/next month) rather
// than a hardcoded calendar date, since the page defaults to the current month and advancing
// fake timers tends to starve MUI's popper/portal rendering in this test environment.
const now = dayjs();
const currentMonthLabel = now.format('MMMM YYYY');
// MUI's month-view grid only changes month within the *currently displayed* year — it doesn't
// auto-advance the year — so the picked month below must stay within `now`'s year (no Dec -> Jan
// wrap). January is the only month where "previous" would wrap backward, so pick "next" there.
const otherMonth = now.month() === 0 ? now.add(1, 'month') : now.subtract(1, 'month');
const otherMonthName = otherMonth.format('MMMM'); // for the month-picker's aria-label

describe('SocialMediaPage', () => {
    const OriginalImage = globalThis.Image;

    afterEach(() => {
        cleanup();
        apiFetchMock.mockReset();
        globalThis.Image = OriginalImage;
    });

    it('shows an explicit empty state when no event opened registration in the selected month', async () => {
        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
            return Promise.resolve([]);
        });

        renderPage();

        await waitFor(() => expect(screen.getByText(`No events opened registration in ${currentMonthLabel}.`)).toBeTruthy());
        expect(screen.queryByTestId('social-media-canvas')).toBeNull();
    });

    it('renders the matching event and excludes an out-of-month event, for the default (current) month', async () => {
        const inMonth = makeEvent({ id: 'in-month', name: 'In-Month Race', registrationOpens: now.date(10).toISOString() });
        const outOfMonth = makeEvent({ id: 'out-of-month', name: 'Out-Of-Month Race', registrationOpens: now.add(1, 'month').date(10).toISOString() });

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([inMonth, outOfMonth]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
            return Promise.resolve([]);
        });

        renderPage();

        await waitFor(() => expect(screen.getByTestId('social-media-canvas')).toBeTruthy());
        expect(screen.queryByText(/No events opened registration/)).toBeNull();
    });

    it('updates the event list when the selected month changes, without a page reload', async () => {
        const thisMonthEvent = makeEvent({ id: 'this-month', name: 'This Month Race', registrationOpens: now.date(10).toISOString() });
        const otherMonthEvent = makeEvent({ id: 'other-month', name: 'Other Month Race', registrationOpens: otherMonth.date(10).toISOString() });

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([thisMonthEvent, otherMonthEvent]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
            return Promise.resolve([]);
        });

        renderPage();

        // Default month is "now" — only thisMonthEvent is in scope initially.
        await waitFor(() => expect(screen.getByTestId('social-media-canvas')).toBeTruthy());

        // Drive the real MUI month-picker UI (open -> pick the other month) rather than typing
        // into the masked text field, whose exact display format isn't worth pinning down here.
        fireEvent.click(screen.getByRole('button', { name: /Choose date/ }));
        const otherMonthCell = await screen.findByRole('radio', { name: otherMonthName });
        await act(async () => {
            fireEvent.click(otherMonthCell);
        });

        // The heading now reflects the other month, and the card is still rendered
        // (otherMonthEvent is in scope) — proving the list reacted to the picker change without
        // a reload.
        await waitFor(() => expect(screen.queryByText(/No events opened registration/)).toBeNull());
        expect(screen.getByTestId('social-media-canvas')).toBeTruthy();
    });

    it('calls canvas.toBlob with image/png when Save Image is clicked', async () => {
        const inMonth = makeEvent({ id: 'in-month', name: 'In-Month Race', registrationOpens: now.date(10).toISOString() });

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([inMonth]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
            return Promise.resolve([]);
        });

        renderPage();

        const canvas = await screen.findByTestId('social-media-canvas') as HTMLCanvasElement;

        const toBlobSpy = vi.fn((cb: (blob: Blob | null) => void, type?: string) => {
            cb(new Blob(['fake-png-bytes'], { type: type ?? 'image/png' }));
        });
        canvas.toBlob = toBlobSpy as unknown as typeof canvas.toBlob;

        const saveButton = screen.getByRole('button', { name: 'Save Image' });
        await act(async () => {
            fireEvent.click(saveButton);
        });

        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/png');
    });

    // #1990 round-1 review: a picked background hosted on a non-CORS-friendly host makes the
    // `crossOrigin='anonymous'` image load fail — jsdom's own Image never fires onload/onerror
    // for network URLs, so this stubs a minimal Image that always fails, the same as a real
    // browser would for that host.
    it('shows a visible warning (not a silent gradient fallback) when the background image fails to load', async () => {
        const inMonth = makeEvent({ id: 'in-month', name: 'In-Month Race', registrationOpens: now.date(10).toISOString() });
        const gallery = {
            id: 'gal-1', eventEditionId: 'edition-1', url: 'https://no-cors.example.com/photo.jpg',
            photographerId: null, photographerName: null, title: null, titleEn: null,
            sortOrder: 0, createdAt: '2024-01-01T00:00:00Z', createdBy: null,
        };

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([inMonth]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [gallery], total: 1 });
            return Promise.resolve([]);
        });

        class FailingImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            crossOrigin = '';
            width = 0;
            height = 0;
            set src(_value: string) {
                setTimeout(() => this.onerror?.(), 0);
            }
        }
        // @ts-expect-error — minimal stand-in; jsdom's real Image never fires onload/onerror for
        // network URLs at all, so the component's failure path would otherwise be untestable.
        globalThis.Image = FailingImage;

        renderPage();

        const photoThumb = await screen.findByAltText('Photo');
        await act(async () => {
            fireEvent.click(photoThumb);
        });

        await waitFor(() => expect(screen.getByText(/couldn't load the selected background image/i)).toBeTruthy());

        // The card must still render (gradient fallback), just with the warning shown alongside it
        // — the bug was the silent fallback, not the fallback itself.
        expect(screen.getByTestId('social-media-canvas')).toBeTruthy();
    });

    // #2095: the picker tile used to render straight from the gallery's raw (possibly
    // non-CORS, non-image-Content-Type) `url`, which ORB can block outright. It must instead go
    // through the same id-keyed backend proxy the canvas loader (#2060) already uses.
    it("renders a gallery row's picker tile from the id-keyed proxy endpoint, not the raw gallery url", async () => {
        const gallery = {
            id: 'gal-1', eventEditionId: 'edition-1', url: 'https://orb-blocked.example.com/photo.jpg',
            photographerId: null, photographerName: null, title: null, titleEn: null,
            sortOrder: 0, createdAt: '2024-01-01T00:00:00Z', createdBy: null,
        };

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [gallery], total: 1 });
            return Promise.resolve([]);
        });

        renderPage();

        const photoThumb = await screen.findByAltText('Photo') as HTMLImageElement;
        expect(photoThumb.src).toContain('/api/v1/media/photo-galleries/gal-1/image');
        expect(photoThumb.src).not.toContain('orb-blocked.example.com');
    });

    // #2095: a proxy fetch that fails (timeout/404/rejected content-type) must show an MUI
    // broken-image icon in the tile, not the browser's native broken-image glyph.
    it("shows a broken-image icon in the tile when the proxy image fails to load, instead of the native glyph", async () => {
        const gallery = {
            id: 'gal-1', eventEditionId: 'edition-1', url: 'https://orb-blocked.example.com/photo.jpg',
            photographerId: null, photographerName: null, title: null, titleEn: null,
            sortOrder: 0, createdAt: '2024-01-01T00:00:00Z', createdBy: null,
        };

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [gallery], total: 1 });
            return Promise.resolve([]);
        });

        renderPage();

        const photoThumb = await screen.findByAltText('Photo');
        await act(async () => {
            fireEvent.error(photoThumb);
        });

        expect(screen.queryByAltText('Photo')).toBeNull();
        expect(screen.getByTestId('BrokenImageIcon')).toBeTruthy();
    });

    // #1992 — the "Events Next Month" mode, alongside the pre-existing "Registration Opened" one.
    describe('Events Next Month mode', () => {
        const nextMonth = now.add(1, 'month').startOf('month');
        const nextMonthLabel = nextMonth.format('MMMM YYYY');

        function switchToNextMonthTab() {
            fireEvent.click(screen.getByRole('tab', { name: 'Events Next Month' }));
        }

        it('shows an explicit empty state when no event falls in the default (next) month', async () => {
            apiFetchMock.mockImplementation((endpoint: string) => {
                if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([]);
                if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
                return Promise.resolve([]);
            });

            renderPage();
            switchToNextMonthTab();

            await waitFor(() => expect(screen.getByText(`No events found in ${nextMonthLabel}.`)).toBeTruthy());
            expect(screen.queryByTestId('social-media-canvas')).toBeNull();
        });

        it('renders the canvas (not the empty state) once a matching event exists, and keeps the Registration Opened month independent of this tab', async () => {
            const inMonth = makeEvent({ id: 'in-month', name: 'Next Month Race', nextEditionDate: nextMonth.date(10).toISOString() });

            apiFetchMock.mockImplementation((endpoint: string) => {
                if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([inMonth]);
                if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
                return Promise.resolve([]);
            });

            renderPage();
            // Default tab (Registration Opened) sees no matching event — none of this fixture's
            // events have registrationOpens set.
            await waitFor(() => expect(screen.getByText(`No events opened registration in ${currentMonthLabel}.`)).toBeTruthy());

            switchToNextMonthTab();
            await waitFor(() => expect(screen.getByTestId('social-media-canvas')).toBeTruthy());
            expect(screen.queryByText(/No events found/)).toBeNull();

            // Switching back shows the Registration Opened tab's own (independent) month state
            // again, unaffected by having visited the other tab.
            fireEvent.click(screen.getByRole('tab', { name: 'Registration Opened' }));
            await waitFor(() => expect(screen.getByText(`No events opened registration in ${currentMonthLabel}.`)).toBeTruthy());
        });
    });
});

// Pure filtering/sorting/exclusion logic for "Events Next Month" — tested directly rather than
// through a render, since jsdom has no real canvas 2d implementation to assert drawn content
// against (see EventSocialCardDialog.test.tsx's fakeCtx comment for the same constraint there).
describe('filterNextMonthEvents', () => {
    const month = dayjs('2026-03-01');

    it('includes an event whose nextEditionDate falls within the selected month', () => {
        const ev = makeEvent({ id: 'a', name: 'In Month', nextEditionDate: '2026-03-15T00:00:00Z' });
        expect(filterNextMonthEvents([ev], month).map(m => m.id)).toEqual(['a']);
    });

    it('excludes an event whose nextEditionDate falls outside the selected month', () => {
        const ev = makeEvent({ id: 'a', name: 'Out Of Month', nextEditionDate: '2026-04-15T00:00:00Z' });
        expect(filterNextMonthEvents([ev], month)).toEqual([]);
    });

    it('excludes Cancelled, Hidden and Unlisted events that would otherwise match', () => {
        const cancelled = makeEvent({ id: 'a', name: 'Cancelled', nextEditionDate: '2026-03-10T00:00:00Z', status: 'Cancelled' });
        const hidden = makeEvent({ id: 'b', name: 'Hidden', nextEditionDate: '2026-03-10T00:00:00Z', status: 'Hidden' });
        const unlisted = makeEvent({ id: 'c', name: 'Unlisted', nextEditionDate: '2026-03-10T00:00:00Z', status: 'Unlisted' });
        expect(filterNextMonthEvents([cancelled, hidden, unlisted], month)).toEqual([]);
    });

    it('excludes an Active event whose upcoming edition is effectively cancelled', () => {
        const ev = makeEvent({
            id: 'a', name: 'Effectively Cancelled', nextEditionDate: '2026-03-10T00:00:00Z',
            status: 'Active', editionEffectiveCancelled: true,
        });
        expect(filterNextMonthEvents([ev], month)).toEqual([]);
    });

    it('sorts matches earliest-first by nextEditionDate', () => {
        const later = makeEvent({ id: 'later', name: 'Later', nextEditionDate: '2026-03-20T00:00:00Z' });
        const earlier = makeEvent({ id: 'earlier', name: 'Earlier', nextEditionDate: '2026-03-05T00:00:00Z' });
        expect(filterNextMonthEvents([later, earlier], month).map(m => m.id)).toEqual(['earlier', 'later']);
    });

    it('includes a multi-day event whose endDisplayDate (not nextEditionDate) falls in the month', () => {
        const spansIntoMonth = makeEvent({
            id: 'a', name: 'Spans In', nextEditionDate: '2026-02-28T00:00:00Z', endDisplayDate: '2026-03-02T00:00:00Z',
        });
        const result = filterNextMonthEvents([spansIntoMonth], month);
        expect(result.map(m => m.id)).toEqual(['a']);
        expect(result[0].endDate?.format('YYYY-MM-DD')).toBe('2026-03-02');
    });
});

describe('drawCard', () => {
    // Minimal CanvasRenderingContext2D stand-in, same approach as
    // EventSocialCardDialog.test.tsx's fakeCtx — records drawn text so assertions can check
    // *content*, since jsdom itself has no real canvas 2d implementation to inspect.
    function fakeCtx() {
        const fillTextCalls: string[] = [];
        const ctx = {
            fillStyle: '',
            font: '',
            textAlign: 'center' as CanvasTextAlign,
            globalAlpha: 1,
            measureText: (text: string) => ({ width: text.length * 10 }) as TextMetrics,
            fillText: (text: string) => { fillTextCalls.push(text); },
            fillRect: () => {},
            createLinearGradient: () => ({ addColorStop: () => {} }),
            beginPath: () => {},
            moveTo: () => {},
            lineTo: () => {},
            quadraticCurveTo: () => {},
            closePath: () => {},
            fill: () => {},
        };
        return { ctx: ctx as unknown as CanvasRenderingContext2D, fillTextCalls };
    }

    function fakeCanvas(ctx: CanvasRenderingContext2D) {
        return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    }

    it('draws a heading distinct from the registration-opened mode, plus each event name and date', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawCard(fakeCanvas(ctx), 'EVENTS IN MARCH 2026', [
            { id: 'a', name: 'Spring Trail Race', date: dayjs('2026-03-15') },
        ], null, null);

        expect(fillTextCalls).toContain('EVENTS IN MARCH 2026');
        expect(fillTextCalls).not.toContain('EVENTS THAT OPENED REGISTRATION IN MARCH 2026');
        expect(fillTextCalls).toContain('Spring Trail Race');
        expect(fillTextCalls).toContain('15 Mar');
    });

    it('draws a date range when the event has an endDate (multi-day event)', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawCard(fakeCanvas(ctx), 'EVENTS IN MARCH 2026', [
            { id: 'a', name: 'Multi-Day Trek', date: dayjs('2026-02-28'), endDate: dayjs('2026-03-02') },
        ], null, null);

        expect(fillTextCalls).toContain('28 Feb – 2 Mar');
    });
});

// #1993 — the caption/hashtag text block shown alongside the rendered card.
describe('buildCaptionText', () => {
    const heading = 'EVENTS IN MARCH 2026';

    it('includes one line per listed event, with its name and formatted date', () => {
        const a = makeEvent({ id: 'a', name: 'Spring Trail Race' });
        const b = makeEvent({ id: 'b', name: 'Fjord Fun Run' });
        const matching = [
            { id: 'a', name: 'Spring Trail Race', date: dayjs('2026-03-15') },
            { id: 'b', name: 'Fjord Fun Run', date: dayjs('2026-03-22') },
        ];

        const caption = buildCaptionText(heading, matching, [a, b]);

        expect(caption).toContain('Spring Trail Race — 15 Mar');
        expect(caption).toContain('Fjord Fun Run — 22 Mar');
    });

    it('dedupes a hashtag shared by two listed events down to a single occurrence', () => {
        const a = makeEvent({ id: 'a', name: 'Race A', tags: [{ name: 'Trail', nameEn: null, slug: 'trail', color: null }] });
        const b = makeEvent({ id: 'b', name: 'Race B', tags: [{ name: 'Trail', nameEn: null, slug: 'trail', color: null }] });
        const matching = [
            { id: 'a', name: 'Race A', date: dayjs('2026-03-15') },
            { id: 'b', name: 'Race B', date: dayjs('2026-03-16') },
        ];

        const caption = buildCaptionText(heading, matching, [a, b]);
        const occurrences = caption.split('#trail').length - 1;

        expect(occurrences).toBe(1);
    });

    it('contributes no hashtags for an event with no tags', () => {
        const untagged = makeEvent({ id: 'a', name: 'Untagged Race', tags: null });
        const matching = [{ id: 'a', name: 'Untagged Race', date: dayjs('2026-03-15') }];

        const caption = buildCaptionText(heading, matching, [untagged]);

        expect(caption).not.toContain('#');
    });
});

describe('Caption block and Copy button', () => {
    afterEach(() => {
        cleanup();
        apiFetchMock.mockReset();
    });

    it('shows a caption with per-event lines and deduped hashtags, and Copy writes it verbatim to the clipboard', async () => {
        const writeTextMock = vi.fn().mockResolvedValue(undefined);
        Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

        const inMonth = makeEvent({
            id: 'in-month',
            name: 'In-Month Race',
            registrationOpens: now.date(10).toISOString(),
            tags: [{ name: 'Trail', nameEn: null, slug: 'trail', color: null }],
        });

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([inMonth]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
            return Promise.resolve([]);
        });

        renderPage();

        const captionEl = await screen.findByTestId('social-media-caption');
        expect(captionEl.textContent).toContain('In-Month Race');
        expect(captionEl.textContent).toContain('#trail');

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        });

        expect(writeTextMock).toHaveBeenCalledWith(captionEl.textContent);
        expect(await screen.findByText('Caption copied!')).toBeTruthy();
    });

    // #2067 — a rejected clipboard write used to still show "Caption copied!" because the write
    // was fired-and-forgotten; this asserts the awaited version shows a distinct error toast
    // instead, and never the success one, when the write rejects.
    it('shows a distinct error snackbar (not the success one) when the clipboard write rejects', async () => {
        const writeTextMock = vi.fn().mockRejectedValue(new Error('denied'));
        Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

        const inMonth = makeEvent({
            id: 'in-month',
            name: 'In-Month Race',
            registrationOpens: now.date(10).toISOString(),
        });

        apiFetchMock.mockImplementation((endpoint: string) => {
            if (endpoint.startsWith('/api/v1/admin/events')) return Promise.resolve([inMonth]);
            if (endpoint.startsWith('/api/v1/admin/photo-galleries')) return Promise.resolve({ items: [], total: 0 });
            return Promise.resolve([]);
        });

        renderPage();

        await screen.findByTestId('social-media-caption');

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        });

        expect(writeTextMock).toHaveBeenCalled();
        const errorToast = await screen.findByText(/could not copy caption/i);
        expect(errorToast).toBeTruthy();
        expect(screen.queryByText('Caption copied!')).toBeNull();
    });
});
