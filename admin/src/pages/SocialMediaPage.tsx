import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Alert,
    Box,
    Button,
    CircularProgress,
    FormControlLabel,
    Paper,
    Snackbar,
    Stack,
    Switch,
    Tooltip,
    Typography,
    useTheme,
} from '@mui/material';
import ShareIcon from '@mui/icons-material/Share';
import DownloadIcon from '@mui/icons-material/Download';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import dayjs, { type Dayjs } from 'dayjs';
import { useEvents } from '../hooks/useEvents';
import { usePhotoGalleriesList, type PhotoGalleryDto } from '../hooks/usePhotoGalleries';
import { getActivityTheme, drawBackground, drawRoundRect, wrapText } from '../utils/cardCanvas';

const CARD_WIDTH = 1080;
const CARD_HEIGHT = 1080;
// Fixed text brand mark — admin has no per-host brand detection (it's a single internal tool,
// unlike frontend's siteForHostname/loadBrandImage — see cardCanvas.ts's header comment).
const BRAND_TEXT = 'hlaupadagskra.is';

interface MatchingEvent {
    id: string;
    name: string;
    date: Dayjs;
}

function drawCard(
    canvas: HTMLCanvasElement,
    monthLabel: string,
    events: MatchingEvent[],
    backgroundImage: HTMLImageElement | null,
    creditText: string | null,
) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = CARD_WIDTH;
    canvas.height = CARD_HEIGHT;
    const W = CARD_WIDTH, H = CARD_HEIGHT;
    const theme = getActivityTheme(undefined, false);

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
        // Semi-opaque overlay so white heading/event text stays legible over any photo.
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(0, 0, W, H);
    } else {
        const bg = ctx.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, theme.bgFrom);
        bg.addColorStop(1, theme.bgTo);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);
        drawBackground(ctx, W, H, theme.mountainColor, undefined);
    }

    // Over a photo the overlay is always dark, so text colors are fixed white/light-grey rather
    // than following the (light-only) activity theme's palette.
    const textColor = backgroundImage ? '#ffffff' : theme.textColor;
    const subtextColor = backgroundImage ? '#e5e7eb' : theme.subtextColor;
    const accent = backgroundImage ? '#f59e0b' : theme.accent;

    let y = 140;
    ctx.textAlign = 'center';

    ctx.font = '900 56px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = accent;
    const headingLines = wrapText(ctx, `EVENTS THAT OPENED REGISTRATION IN ${monthLabel.toUpperCase()}`, W - 140);
    for (const line of headingLines) {
        ctx.fillText(line, W / 2, y);
        y += 68;
    }
    y += 40;

    for (const ev of events) {
        ctx.font = '600 42px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillStyle = textColor;
        const nameLines = wrapText(ctx, ev.name, W - 200);
        for (const line of nameLines) {
            ctx.fillText(line, W / 2, y);
            y += 50;
        }
        ctx.font = '36px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillStyle = subtextColor;
        ctx.fillText(ev.date.format('D MMM'), W / 2, y);
        y += 70;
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

// Thumbnail tile for the background-image picker — shared by the "no background" tile and every
// PhotoGallery row so selection styling (border/ring) stays in one place.
function BackgroundTile({ label, imageUrl, selected, onClick }: { label: string; imageUrl: string | null; selected: boolean; onClick: () => void }) {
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

export default function SocialMediaPage() {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [month, setMonth] = useState<Dayjs>(dayjs().startOf('month'));
    const [backgroundId, setBackgroundId] = useState<string | null>(null);
    const [creditPhotographer, setCreditPhotographer] = useState(true);
    const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement | null>(null);
    // #1990 review: a non-CORS-friendly URL (PhotoGalleryManager's URL field has no host
    // restriction) makes the image load fail silently, so the card used to fall back to the
    // gradient with no indication anything was wrong — even though the picker thumbnail (a plain
    // <img>, unaffected by crossOrigin) still rendered it fine. This surfaces that failure.
    const [backgroundLoadError, setBackgroundLoadError] = useState(false);
    const [snackbar, setSnackbar] = useState('');

    const { events, loading: eventsLoading } = useEvents();
    const { galleries, loading: galleriesLoading } = usePhotoGalleriesList();

    const selectedGallery = useMemo<PhotoGalleryDto | null>(
        () => galleries.find(g => g.id === backgroundId) ?? null,
        [galleries, backgroundId],
    );

    const matchingEvents = useMemo<MatchingEvent[]>(() => {
        return events
            .filter((ev): ev is typeof ev & { registrationOpens: string } => !!ev.registrationOpens && dayjs(ev.registrationOpens).isSame(month, 'month'))
            .map(ev => ({ id: ev.id, name: ev.name, date: dayjs(ev.registrationOpens) }))
            .sort((a, b) => a.date.valueOf() - b.date.valueOf());
    }, [events, month]);

    // Load the selected background image into an HTMLImageElement whenever the pick changes —
    // crossOrigin is set before `src` so a CORS-enabled source doesn't taint the canvas and block
    // toBlob() later. Clearing backgroundImage back to null when the "None" tile is picked
    // happens in that tile's own onClick (below), not here — this effect only ever needs to
    // *set* an image, never reset one, which keeps it from calling setState synchronously on
    // every run (react-hooks/set-state-in-effect).
    useEffect(() => {
        if (!selectedGallery) return;
        let cancelled = false;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { if (!cancelled) { setBackgroundImage(img); setBackgroundLoadError(false); } };
        img.onerror = () => { if (!cancelled) { setBackgroundImage(null); setBackgroundLoadError(true); } };
        img.src = selectedGallery.url;
        return () => { cancelled = true; };
    }, [selectedGallery]);

    const hasCreditablePhoto = !!selectedGallery?.photographerName;
    const showCredit = creditPhotographer && hasCreditablePhoto;

    useEffect(() => {
        if (matchingEvents.length === 0) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const frame = requestAnimationFrame(() => {
            drawCard(
                canvas,
                month.format('MMMM YYYY'),
                matchingEvents,
                backgroundImage,
                showCredit ? (selectedGallery?.photographerName ?? null) : null,
            );
        });
        return () => cancelAnimationFrame(frame);
    }, [matchingEvents, month, backgroundImage, showCredit, selectedGallery]);

    const handleSave = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.toBlob(blob => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `registration-opened-${month.format('YYYY-MM')}.png`;
            a.click();
            URL.revokeObjectURL(url);
            setSnackbar('Image saved!');
        }, 'image/png');
    }, [month]);

    return (
        <Box sx={{ maxWidth: 1000, mx: 'auto', p: { xs: 1, sm: 3 } }}>
            <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 1 }}>
                <ShareIcon color="primary" />
                <Typography variant="h5" fontWeight={700}>Social Media</Typography>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                Generate an Instagram-ready graphic of events that opened registration in a given month.
            </Typography>

            <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, gap: 3 }}>
                <Paper variant="outlined" sx={{ p: 2, flex: 1, minWidth: 0 }}>
                    <Stack spacing={2.5}>
                        <DatePicker
                            label="Month"
                            views={['year', 'month']}
                            openTo="month"
                            value={month}
                            onChange={(value) => { if (value) setMonth(value.startOf('month')); }}
                            slotProps={{ textField: { fullWidth: true, size: 'small' } }}
                        />

                        <Box>
                            <Typography variant="subtitle2" fontWeight={700} gutterBottom>Background image</Typography>
                            {galleriesLoading ? (
                                <CircularProgress size={24} />
                            ) : (
                                <Box sx={{ display: 'flex', gap: 1, overflowX: 'auto', pb: 1 }}>
                                    <BackgroundTile
                                        label="No background (gradient)"
                                        imageUrl={null}
                                        selected={backgroundId === null}
                                        onClick={() => { setBackgroundId(null); setBackgroundImage(null); setBackgroundLoadError(false); }}
                                    />
                                    {galleries.map(g => (
                                        <BackgroundTile
                                            key={g.id}
                                            label={g.photographerName ? `Photo by ${g.photographerName}` : 'Photo'}
                                            imageUrl={g.url}
                                            selected={backgroundId === g.id}
                                            onClick={() => { setBackgroundId(g.id); setBackgroundLoadError(false); }}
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

                        <Button
                            variant="contained"
                            startIcon={<DownloadIcon />}
                            onClick={handleSave}
                            disabled={matchingEvents.length === 0}
                        >
                            Save Image
                        </Button>
                    </Stack>
                </Paper>

                <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    {eventsLoading ? (
                        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
                            <CircularProgress />
                        </Box>
                    ) : matchingEvents.length === 0 ? (
                        <Alert severity="info" sx={{ width: '100%' }}>
                            No events opened registration in {month.format('MMMM YYYY')}.
                        </Alert>
                    ) : (
                        <canvas
                            ref={canvasRef}
                            data-testid="social-media-canvas"
                            style={{
                                width: '100%',
                                maxWidth: 400,
                                height: 'auto',
                                aspectRatio: '1',
                                borderRadius: 12,
                                boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
                            }}
                        />
                    )}
                </Box>
            </Box>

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
        </Box>
    );
}
