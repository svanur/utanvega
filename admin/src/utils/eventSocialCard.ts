// Canvas drawing helpers for the per-event "Generate social card" dialog (#1991) — split out of
// EventSocialCardDialog.tsx (#2056) so that file can keep react-refresh happy (a component file
// may only export components). Same spirit as cardCanvas.ts's own exported drawing primitives,
// which this module builds on (drawBackground, drawRoundRect, getActivityTheme, wrapText).
import dayjs from 'dayjs';
import type { EventDetailDto, EventTagInfo } from '../hooks/useEvents';
import { drawBackground, drawRoundRect, getActivityTheme, wrapText } from './cardCanvas';

const CARD_WIDTH = 1080;
const CARD_HEIGHT = 1080;
// Same fixed text brand mark as SocialMediaPage.tsx — admin has no per-host brand detection.
const BRAND_TEXT = 'hlaupadagskra.is';

// Standard WCAG-ish relative luminance check — picks black or white badge text so a tag's own
// (arbitrary, admin-chosen) color never ends up low-contrast against its own label.
export function contrastTextColor(hex: string): string {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!match) return '#ffffff';
    const value = match[1];
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.6 ? '#1a1a1a' : '#ffffff';
}

// Lays out one badge per tag, wrapping onto additional centered rows once a row would overflow
// maxWidth — same greedy-wrap idea as cardCanvas.ts's wrapText, but per-badge since a tag name is
// never split mid-word. Returns the y position just below the last row drawn.
export function drawTagBadges(
    ctx: CanvasRenderingContext2D,
    tags: EventTagInfo[],
    outlineColor: string,
    outlineTextColor: string,
    centerX: number,
    startY: number,
    maxWidth: number,
): number {
    if (tags.length === 0) return startY;
    const paddingX = 24;
    const gap = 14;
    const rowGap = 16;
    const badgeHeight = 56;
    ctx.font = '600 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

    const measured = tags.map(tag => ({ tag, width: ctx.measureText(tag.name).width + paddingX * 2 }));
    const rows: (typeof measured)[] = [];
    let row: typeof measured = [];
    let rowWidth = 0;
    for (const item of measured) {
        const nextWidth = rowWidth + item.width + (row.length > 0 ? gap : 0);
        if (nextWidth > maxWidth && row.length > 0) {
            rows.push(row);
            row = [item];
            rowWidth = item.width;
        } else {
            row.push(item);
            rowWidth = nextWidth;
        }
    }
    if (row.length > 0) rows.push(row);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let y = startY;
    for (const r of rows) {
        const totalWidth = r.reduce((sum, item) => sum + item.width, 0) + gap * (r.length - 1);
        let x = centerX - totalWidth / 2;
        for (const { tag, width } of r) {
            const filled = !!tag.color;
            drawRoundRect(ctx, x, y, width, badgeHeight, badgeHeight / 2);
            if (filled) {
                ctx.fillStyle = tag.color!;
                ctx.fill();
            } else {
                ctx.strokeStyle = outlineColor;
                ctx.lineWidth = 2;
                ctx.stroke();
            }
            ctx.fillStyle = filled ? contrastTextColor(tag.color!) : outlineTextColor;
            ctx.fillText(tag.name, x + width / 2, y + badgeHeight / 2 + 1);
            x += width + gap;
        }
        y += badgeHeight + rowGap;
    }
    ctx.textBaseline = 'alphabetic';
    return y;
}

export function drawEventCard(
    canvas: HTMLCanvasElement,
    event: EventDetailDto,
    backgroundImage: HTMLImageElement | null,
    creditText: string | null,
) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = CARD_WIDTH;
    canvas.height = CARD_HEIGHT;
    const W = CARD_WIDTH, H = CARD_HEIGHT;
    const theme = getActivityTheme(event.activityType, false);

    if (backgroundImage && backgroundImage.width > 0 && backgroundImage.height > 0) {
        // Cover-fit: scale so the shorter dimension fills the card, then center-crop the overflow.
        const imgRatio = backgroundImage.width / backgroundImage.height;
        const boxRatio = W / H;
        let drawW = W, drawH = H, offsetX = 0, offsetY = 0;
        if (imgRatio > boxRatio) {
            drawH = H;
            drawW = H * imgRatio;
            offsetX = (W - drawW) / 2;
        } else {
            drawW = W;
            drawH = W / imgRatio;
            offsetY = (H - drawH) / 2;
        }
        ctx.drawImage(backgroundImage, offsetX, offsetY, drawW, drawH);
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(0, 0, W, H);
    } else {
        const bg = ctx.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, theme.bgFrom);
        bg.addColorStop(1, theme.bgTo);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);
        drawBackground(ctx, W, H, theme.mountainColor, event.activityType);
    }

    // Over a photo the overlay is always dark, so text colors are fixed white/light-grey rather
    // than following the (light-only) activity theme's palette — same rule as SocialMediaPage.
    const textColor = backgroundImage ? '#ffffff' : theme.textColor;
    const subtextColor = backgroundImage ? '#e5e7eb' : theme.subtextColor;
    const accent = backgroundImage ? '#f59e0b' : theme.accent;

    let y = 180;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    ctx.font = '900 64px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = textColor;
    const nameLines = wrapText(ctx, event.name, W - 160);
    for (const line of nameLines) {
        ctx.fillText(line, W / 2, y);
        y += 76;
    }
    y += 20;

    // Date/location lines are each omitted outright when the field is null — never a "null" or
    // blank placeholder line (acceptance criteria).
    if (event.nextEditionDate) {
        ctx.font = '600 42px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillStyle = accent;
        ctx.fillText(dayjs(event.nextEditionDate).format('D MMM YYYY'), W / 2, y);
        y += 60;
    }

    if (event.locationName) {
        ctx.font = '36px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillStyle = subtextColor;
        ctx.fillText(`\u{1F4CD} ${event.locationName}`, W / 2, y);
        y += 56;
    }

    if (event.tags && event.tags.length > 0) {
        y += 24;
        drawTagBadges(ctx, event.tags, accent, textColor, W / 2, y, W - 160);
    }

    if (creditText) {
        ctx.font = '32px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillStyle = subtextColor;
        ctx.textAlign = 'right';
        ctx.fillText(`\u{1F4F7} ${creditText}`, W - 40, H - 80);
        ctx.textAlign = 'center';
    }

    ctx.font = '30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = subtextColor;
    ctx.fillText(BRAND_TEXT, W / 2, H - 48);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.5;
    drawRoundRect(ctx, W / 2 - 70, H - 30, 140, 4, 2);
    ctx.fill();
    ctx.globalAlpha = 1;
}
