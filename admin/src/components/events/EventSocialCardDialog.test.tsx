// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EventSocialCardDialog from './EventSocialCardDialog';
import { contrastTextColor, drawEventCard, drawTagBadges } from '../../utils/eventSocialCard';
import type { EventDetailDto, EventEditionDto, EventTagInfo } from '../../hooks/useEvents';

// Minimal CanvasRenderingContext2D stand-in, extended from cardCanvas.test.ts's own fakeCtx with
// the extra methods drawEventCard/drawTagBadges need (fillRect/drawImage/gradients/fill/stroke) —
// records what was drawn so assertions can check *content* (which lines/colors), not just that
// drawing happened, since jsdom itself has no real canvas 2d implementation to inspect.
function fakeCtx() {
    let fillStyle = '';
    let strokeStyle = '';
    const fillTextCalls: { text: string; fillStyle: string }[] = [];
    const fillRectCalls: { fillStyle: string }[] = [];
    const fillCalls: { fillStyle: string }[] = [];
    const strokeCalls: { strokeStyle: string }[] = [];
    const drawImageCalls: unknown[][] = [];
    let gradientCreated = false;
    const ctx = {
        get fillStyle() { return fillStyle; },
        set fillStyle(v: string) { fillStyle = v; },
        get strokeStyle() { return strokeStyle; },
        set strokeStyle(v: string) { strokeStyle = v; },
        lineWidth: 0,
        font: '',
        textAlign: 'left' as CanvasTextAlign,
        textBaseline: 'alphabetic' as CanvasTextBaseline,
        globalAlpha: 1,
        measureText: (text: string) => ({ width: text.length * 10 }) as TextMetrics,
        fillText: (text: string) => { fillTextCalls.push({ text, fillStyle }); },
        fillRect: () => { fillRectCalls.push({ fillStyle }); },
        drawImage: (...args: unknown[]) => { drawImageCalls.push(args); },
        createLinearGradient: () => { gradientCreated = true; return { addColorStop: () => {} }; },
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        quadraticCurveTo: () => {},
        closePath: () => {},
        fill: () => { fillCalls.push({ fillStyle }); },
        stroke: () => { strokeCalls.push({ strokeStyle }); },
    };
    return {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        fillTextCalls, fillRectCalls, fillCalls, strokeCalls, drawImageCalls,
        gradientCreated: () => gradientCreated,
    };
}

function fakeCanvas(ctx: CanvasRenderingContext2D | null) {
    return {
        width: 0,
        height: 0,
        getContext: () => ctx,
    } as unknown as HTMLCanvasElement;
}

function buildEdition(overrides: Partial<EventEditionDto> = {}): EventEditionDto {
    return {
        id: 'edition-1',
        eventId: 'event-1',
        year: 2026,
        date: '2026-06-01',
        endDate: null,
        title: null,
        titleEn: null,
        registrationUrl: null,
        resultsUrl: null,
        notes: null,
        notesEn: null,
        registrationStatus: 'Open',
        registrationOpens: null,
        registrationCloses: null,
        trailId: null,
        trailName: null,
        trailSlug: null,
        races: [],
        galleries: [],
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: null,
        status: 'Confirmed',
        effectiveCancelled: false,
        needsReview: false,
        ...overrides,
    };
}

function buildEvent(overrides: Partial<EventDetailDto> = {}): EventDetailDto {
    return {
        id: 'event-1',
        name: 'Test Trail Race',
        nameEn: null,
        slug: 'test-trail-race',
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
        createdAt: '2025-01-01T00:00:00Z',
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
        upcomingDates: [],
        editions: [],
        tags: [],
        ...overrides,
    };
}

describe('contrastTextColor', () => {
    it('picks white text for a dark background', () => {
        expect(contrastTextColor('#1a1a2e')).toBe('#ffffff');
    });

    it('picks dark text for a light background', () => {
        expect(contrastTextColor('#ffffff')).toBe('#1a1a1a');
    });

    it('falls back to white for an unparseable value, rather than throwing', () => {
        expect(contrastTextColor('not-a-color')).toBe('#ffffff');
    });
});

describe('drawTagBadges', () => {
    it('fills a badge with the tag\'s own color', () => {
        const { ctx, fillCalls } = fakeCtx();
        const tags: EventTagInfo[] = [{ name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000' }];
        drawTagBadges(ctx, tags, '#000000', '#111111', 500, 100, 900);
        expect(fillCalls.some(c => c.fillStyle === '#ff0000')).toBe(true);
    });

    it('strokes (outlines) rather than fills a badge whose tag has no color', () => {
        const { ctx, fillCalls, strokeCalls } = fakeCtx();
        const tags: EventTagInfo[] = [{ name: 'Night', nameEn: null, slug: 'night', color: null }];
        drawTagBadges(ctx, tags, '#abcdef', '#111111', 500, 100, 900);
        expect(strokeCalls.some(c => c.strokeStyle === '#abcdef')).toBe(true);
        expect(fillCalls.length).toBe(0);
    });

    it('returns the unchanged y when there are no tags', () => {
        const { ctx } = fakeCtx();
        expect(drawTagBadges(ctx, [], '#000', '#111', 500, 250, 900)).toBe(250);
    });

    it('wraps onto a second row once badges would overflow maxWidth, advancing y by more than one row', () => {
        const { ctx } = fakeCtx();
        // Each badge under the fake 10px/char metric is wide; a tight maxWidth forces a wrap.
        const tags: EventTagInfo[] = [
            { name: 'AAAAAAAAAA', nameEn: null, slug: 'a', color: '#ff0000' },
            { name: 'BBBBBBBBBB', nameEn: null, slug: 'b', color: '#00ff00' },
        ];
        const singleRowY = drawTagBadges(fakeCtx().ctx, tags, '#000', '#111', 500, 100, 5000);
        const wrappedY = drawTagBadges(ctx, tags, '#000', '#111', 500, 100, 150);
        expect(wrappedY).toBeGreaterThan(singleRowY);
    });
});

describe('drawEventCard', () => {
    it('returns without throwing when the canvas has no 2d context (jsdom default)', () => {
        expect(() => drawEventCard(fakeCanvas(null), buildEvent(), null, null)).not.toThrow();
    });

    it('omits the date line entirely when nextEditionDate is null', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent({ nextEditionDate: null }), null, null);
        expect(fillTextCalls.some(c => /\d{4}/.test(c.text))).toBe(false);
    });

    it('draws a formatted date line when nextEditionDate is set', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent({ nextEditionDate: '2026-06-01T00:00:00Z' }), null, null);
        expect(fillTextCalls.some(c => c.text.includes('2026'))).toBe(true);
    });

    it('omits the location line entirely when locationName is null', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent({ locationName: null }), null, null);
        expect(fillTextCalls.some(c => c.text.includes('\u{1F4CD}'))).toBe(false);
    });

    it('draws the location line, prefixed with a pin, when locationName is set', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent({ locationName: 'Reykjavik' }), null, null);
        expect(fillTextCalls.some(c => c.text === `\u{1F4CD} Reykjavik`)).toBe(true);
    });

    it('never renders the literal word "null" anywhere on the card', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent({ nextEditionDate: null, locationName: null, tags: [] }), null, null);
        expect(fillTextCalls.some(c => /null/i.test(c.text))).toBe(false);
    });

    it('draws a badge per tag when the event has tags assigned', () => {
        const { ctx, fillCalls } = fakeCtx();
        const tags: EventTagInfo[] = [
            { name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000' },
            { name: 'Night', nameEn: null, slug: 'night', color: '#0000ff' },
        ];
        drawEventCard(fakeCanvas(ctx), buildEvent({ tags }), null, null);
        expect(fillCalls.filter(c => c.fillStyle === '#ff0000' || c.fillStyle === '#0000ff').length).toBeGreaterThanOrEqual(2);
    });

    it('uses the gradient background (not drawImage) when no background image is given', () => {
        const { ctx, gradientCreated, drawImageCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent(), null, null);
        expect(gradientCreated()).toBe(true);
        expect(drawImageCalls.length).toBe(0);
    });

    it('draws the supplied image cover-fit with a dark overlay instead of the gradient', () => {
        const { ctx, gradientCreated, drawImageCalls, fillRectCalls } = fakeCtx();
        const image = { width: 800, height: 600 } as HTMLImageElement;
        drawEventCard(fakeCanvas(ctx), buildEvent(), image, null);
        expect(drawImageCalls.length).toBe(1);
        expect(gradientCreated()).toBe(false);
        expect(fillRectCalls.some(c => c.fillStyle === 'rgba(0,0,0,0.55)')).toBe(true);
    });

    it('draws a photographer credit watermark only when creditText is provided', () => {
        const { ctx, fillTextCalls } = fakeCtx();
        drawEventCard(fakeCanvas(ctx), buildEvent(), null, 'Jane Doe');
        expect(fillTextCalls.some(c => c.text.includes('Jane Doe'))).toBe(true);

        const without = fakeCtx();
        drawEventCard(fakeCanvas(without.ctx), buildEvent(), null, null);
        expect(without.fillTextCalls.some(c => c.text.includes('Jane Doe'))).toBe(false);
    });
});

describe('EventSocialCardDialog', () => {
    const OriginalImage = globalThis.Image;

    afterEach(() => {
        cleanup();
        globalThis.Image = OriginalImage;
    });

    it('renders the dialog title and canvas when open', () => {
        render(<EventSocialCardDialog open event={buildEvent()} onClose={() => {}} />);
        expect(screen.getByText('Generate social card')).toBeTruthy();
        expect(screen.getByTestId('event-social-card-canvas')).toBeTruthy();
    });

    it('shows an explicit "no photos" message instead of an empty picker when no edition has a gallery', () => {
        render(<EventSocialCardDialog open event={buildEvent({ editions: [buildEdition({ galleries: [] })] })} onClose={() => {}} />);
        expect(screen.getByText(/No photos on this event's editions yet/)).toBeTruthy();
    });

    it('lists every photo across every edition in the background picker', () => {
        const editions = [
            buildEdition({ id: 'e1', galleries: [{ url: 'https://example.com/a.jpg', title: null, titleEn: null, photographerName: 'Anna', photographerSlug: null, sortOrder: 0 }] }),
            buildEdition({ id: 'e2', galleries: [{ url: 'https://example.com/b.jpg', title: null, titleEn: null, photographerName: null, photographerSlug: null, sortOrder: 0 }] }),
        ];
        render(<EventSocialCardDialog open event={buildEvent({ editions })} onClose={() => {}} />);
        expect(screen.getByAltText('Photo by Anna')).toBeTruthy();
        expect(screen.getByAltText('Photo')).toBeTruthy();
    });

    it('disables the credit switch when the selected photo has no photographerName', async () => {
        class SuccessImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            crossOrigin = '';
            width = 400;
            height = 400;
            set src(_value: string) { setTimeout(() => this.onload?.(), 0); }
        }
        // @ts-expect-error minimal stand-in, same pattern as SocialMediaPage.test.tsx's FailingImage
        globalThis.Image = SuccessImage;

        const editions = [buildEdition({ galleries: [{ url: 'https://example.com/a.jpg', title: null, titleEn: null, photographerName: null, photographerSlug: null, sortOrder: 0 }] })];
        render(<EventSocialCardDialog open event={buildEvent({ editions })} onClose={() => {}} />);

        const thumb = screen.getByAltText('Photo');
        await act(async () => { fireEvent.click(thumb); });

        await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Credit photographer' })).toHaveProperty('disabled', true));
    });

    it('enables the credit switch, defaulted on, when the selected photo has a photographerName', async () => {
        class SuccessImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            crossOrigin = '';
            width = 400;
            height = 400;
            set src(_value: string) { setTimeout(() => this.onload?.(), 0); }
        }
        // @ts-expect-error minimal stand-in
        globalThis.Image = SuccessImage;

        const editions = [buildEdition({ galleries: [{ url: 'https://example.com/a.jpg', title: null, titleEn: null, photographerName: 'Anna', photographerSlug: null, sortOrder: 0 }] })];
        render(<EventSocialCardDialog open event={buildEvent({ editions })} onClose={() => {}} />);

        const thumb = screen.getByAltText('Photo by Anna');
        await act(async () => { fireEvent.click(thumb); });

        await waitFor(() => {
            const checkbox = screen.getByRole('checkbox', { name: 'Credit photographer' });
            expect(checkbox).toHaveProperty('disabled', false);
            expect(checkbox).toHaveProperty('checked', true);
        });
    });

    it('calls canvas.toBlob with image/png when Save Image is clicked', async () => {
        render(<EventSocialCardDialog open event={buildEvent()} onClose={() => {}} />);
        const canvas = screen.getByTestId('event-social-card-canvas') as HTMLCanvasElement;

        const toBlobSpy = vi.fn((cb: (blob: Blob | null) => void, type?: string) => {
            cb(new Blob(['fake-png-bytes'], { type: type ?? 'image/png' }));
        });
        canvas.toBlob = toBlobSpy as unknown as typeof canvas.toBlob;

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Image' })); });

        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/png');
    });
});
