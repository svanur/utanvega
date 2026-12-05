// Per-event "Generate social card" dialog (#1991) — a single-event sibling to
// SocialMediaPage.tsx's month-roundup card (#1990), built on the same admin-local
// cardCanvas.ts primitives. Deliberately NOT a shared component with SocialMediaPage: that page
// draws a list of events for a month, this draws one event's own name/date/location/tags, and
// the two layouts don't overlap enough to be worth forcing into one drawCard signature.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Alert,
    Box,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    IconButton,
    Snackbar,
    Stack,
    Switch,
    Tooltip,
    Typography,
    useTheme,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import DownloadIcon from '@mui/icons-material/Download';
import dayjs from 'dayjs';
import type { EditionPhotoGallery, EventDetailDto, EventTagInfo } from '../../hooks/useEvents';
import { drawBackground, drawRoundRect, getActivityTheme, wrapText } from '../../utils/cardCanvas';

const CARD_WIDTH = 1080;
const CARD_HEIGHT = 1080;
// Same fixed text brand mark as SocialMediaPage.tsx — admin has no per-host brand detection.
const BRAND_TEXT = 'hlaupadagskra.is';

// A gallery photo keyed by its position (editionIndex-photoIndex), not an id — EditionPhotoGallery
// (useEvents.ts:72-78) has no id field of its own, and a url could theoretically repeat across
// editions, so the position is the only stable, collision-free key available here.
interface KeyedPhoto {
    key: string;
    photo: EditionPhotoGallery;
}

// Exported (alongside drawTagBadges/drawEventCard below) purely for direct unit testing with a
// fake 2d context, same spirit as cardCanvas.ts's own exported drawing primitives — GalleryTile
// stays component-local since it has no standalone logic worth testing outside React.
//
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

// Thumbnail tile for the background-image picker — mirrors SocialMediaPage.tsx's own (module-
// private, not exported) BackgroundTile. Duplicated rather than imported: the two dialogs are
// otherwise independent, and importing a page-local component into a form-card dialog would
// couple them for no shared behavior beyond this one tile's styling.
function GalleryTile({ label, imageUrl, selected, onClick }: { label: string; imageUrl: string | null; selected: boolean; onClick: () => void }) {
    const theme = useTheme();
    return (
        <Tooltip title={label}>
            <Box
                onClick={onClick}
                sx={{
                    width: 72,
                    height: 72,
                    flexShrink: 0,
                    borderRadius: 1.5,
                    border: '3px solid',
                    borderColor: selected ? 'primary.main' : 'divider',
                    overflow: 'hidden',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    bgcolor: imageUrl ? 'transparent' : 'action.hover',
                    boxShadow: selected ? `0 0 0 2px ${theme.palette.primary.main}` : 'none',
                }}
            >
                {imageUrl ? (
                    <Box component="img" src={imageUrl} alt={label} sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                    <Typography variant="caption" color="text.secondary" sx={{ textAlign: 'center', px: 0.5 }}>None</Typography>
                )}
            </Box>
        </Tooltip>
    );
}

interface EventSocialCardDialogProps {
    open: boolean;
    event: EventDetailDto;
    onClose: () => void;
}

// All of the dialog's own state (selected background, credit toggle, etc.) lives here rather
// than in the exported shell below, and this body is only ever mounted while `open` is true (see
// the shell's `{open && <...Body/>}`) — reopening the dialog (for the same event or a different
// one) therefore always starts from this component's useState initializers, with no explicit
// reset-on-open effect needed. An effect that called setState synchronously on every open would
// trip react-hooks/set-state-in-effect anyway, so this mount/unmount approach is both simpler and
// lint-clean.
function EventSocialCardDialogBody({ event, onClose }: { event: EventDetailDto; onClose: () => void }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [creditPhotographer, setCreditPhotographer] = useState(true);
    const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement | null>(null);
    // Same rationale as SocialMediaPage.tsx: a non-CORS-friendly background URL fails to load
    // silently (the canvas falls back to the gradient) unless this surfaces it explicitly.
    const [backgroundLoadError, setBackgroundLoadError] = useState(false);
    const [snackbar, setSnackbar] = useState('');

    // Every photo across every edition of this event — no new fetch, event.editions[].galleries
    // is already on the EventDetailDto the dialog is given.
    const flatPhotos = useMemo<KeyedPhoto[]>(
        () => event.editions.flatMap((edition, editionIndex) =>
            edition.galleries.map((photo, photoIndex) => ({ key: `${editionIndex}-${photoIndex}`, photo }))),
        [event.editions],
    );

    const selectedPhoto = useMemo<EditionPhotoGallery | null>(
        () => flatPhotos.find(p => p.key === selectedKey)?.photo ?? null,
        [flatPhotos, selectedKey],
    );

    // Same load-then-draw pattern as SocialMediaPage.tsx — crossOrigin set before src so a
    // CORS-enabled source doesn't taint the canvas and block toBlob() later.
    useEffect(() => {
        if (!selectedPhoto) return;
        let cancelled = false;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { if (!cancelled) { setBackgroundImage(img); setBackgroundLoadError(false); } };
        img.onerror = () => { if (!cancelled) { setBackgroundImage(null); setBackgroundLoadError(true); } };
        img.src = selectedPhoto.url;
        return () => { cancelled = true; };
    }, [selectedPhoto]);

    const hasCreditablePhoto = !!selectedPhoto?.photographerName;
    const showCredit = creditPhotographer && hasCreditablePhoto;

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const frame = requestAnimationFrame(() => {
            drawEventCard(canvas, event, backgroundImage, showCredit ? (selectedPhoto?.photographerName ?? null) : null);
        });
        return () => cancelAnimationFrame(frame);
    }, [event, backgroundImage, showCredit, selectedPhoto]);

    const handleSave = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.toBlob(blob => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${event.slug}-social-card.png`;
            a.click();
            URL.revokeObjectURL(url);
            setSnackbar('Image saved!');
        }, 'image/png');
    }, [event.slug]);

    return (
        <>
            <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                Generate social card
                <IconButton size="small" onClick={onClose}><CloseIcon fontSize="small" /></IconButton>
            </DialogTitle>
            <DialogContent>
                <Stack spacing={2.5}>
                    <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                        <canvas
                            ref={canvasRef}
                            data-testid="event-social-card-canvas"
                            style={{
                                width: '100%',
                                maxWidth: 360,
                                height: 'auto',
                                aspectRatio: '1',
                                borderRadius: 12,
                                boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
                            }}
                        />
                    </Box>

                    <Box>
                        <Typography variant="subtitle2" fontWeight={700} gutterBottom>Background image</Typography>
                        {flatPhotos.length === 0 ? (
                            <Typography variant="body2" color="text.secondary">
                                No photos on this event's editions yet — using the activity-themed gradient.
                            </Typography>
                        ) : (
                            <Box sx={{ display: 'flex', gap: 1, overflowX: 'auto', pb: 1 }}>
                                <GalleryTile
                                    label="No background (gradient)"
                                    imageUrl={null}
                                    selected={selectedKey === null}
                                    onClick={() => { setSelectedKey(null); setBackgroundImage(null); setBackgroundLoadError(false); }}
                                />
                                {flatPhotos.map(({ key, photo }) => (
                                    <GalleryTile
                                        key={key}
                                        label={photo.photographerName ? `Photo by ${photo.photographerName}` : 'Photo'}
                                        imageUrl={photo.url}
                                        selected={selectedKey === key}
                                        onClick={() => { setSelectedKey(key); setBackgroundLoadError(false); }}
                                    />
                                ))}
                            </Box>
                        )}
                        {backgroundLoadError && (
                            <Alert severity="warning" sx={{ mt: 1 }}>
                                Couldn't load the selected background image — showing the gradient background instead.
                            </Alert>
                        )}
                    </Box>

                    <Tooltip title={hasCreditablePhoto ? '' : 'The selected background has no photographer on file'}>
                        <span>
                            <FormControlLabel
                                control={
                                    <Switch
                                        checked={creditPhotographer}
                                        disabled={!hasCreditablePhoto}
                                        onChange={(e) => setCreditPhotographer(e.target.checked)}
                                    />
                                }
                                label="Credit photographer"
                            />
                        </span>
                    </Tooltip>
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Close</Button>
                <Button variant="contained" startIcon={<DownloadIcon />} onClick={handleSave}>
                    Save Image
                </Button>
            </DialogActions>

            <Snackbar
                open={!!snackbar}
                autoHideDuration={3000}
                onClose={() => setSnackbar('')}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
            >
                <Alert onClose={() => setSnackbar('')} severity="success" sx={{ width: '100%' }}>
                    {snackbar}
                </Alert>
            </Snackbar>
        </>
    );
}

// Exported shell — owns only the Dialog's open/close, mounting EventSocialCardDialogBody (and
// all of its state) fresh on every open. `key={event.id}` additionally forces a remount if the
// event itself changes while the dialog happens to stay open.
export default function EventSocialCardDialog({ open, event, onClose }: EventSocialCardDialogProps) {
    return (
        <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
            {open && <EventSocialCardDialogBody key={event.id} event={event} onClose={onClose} />}
        </Dialog>
    );
}
