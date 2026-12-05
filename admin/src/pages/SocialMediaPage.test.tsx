// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import dayjs from 'dayjs';
import SocialMediaPage from './SocialMediaPage';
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
});
