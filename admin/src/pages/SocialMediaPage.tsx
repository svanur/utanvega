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
    Tab,
    Tabs,
    Tooltip,
    Typography,
    useTheme,
} from '@mui/material';
import ShareIcon from '@mui/icons-material/Share';
import DownloadIcon from '@mui/icons-material/Download';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import BrokenImageIcon from '@mui/icons-material/BrokenImage';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import dayjs, { type Dayjs } from 'dayjs';
import { useEvents, type EventSummaryDto } from '../hooks/useEvents';
import { usePhotoGalleriesList, type PhotoGalleryDto } from '../hooks/usePhotoGalleries';
import { getActivityTheme, drawBackground, drawRoundRect, wrapText } from '../utils/cardCanvas';

const CARD_WIDTH = 1080;
const CARD_HEIGHT = 1080;
// Fixed text brand mark — admin has no per-host brand detection (it's a single internal tool,
// unlike frontend's siteForHostname/loadBrandImage — see cardCanvas.ts's header comment).
const BRAND_TEXT = 'hlaupadagskra.is';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';

// #1992: a second card mode alongside the original "registration opened" one. Each mode owns its
// own month (they're independent pickers — see registrationMonth/nextMonthMonth below) and its
// own heading/filename/empty-state text, but shares the same drawCard/handleSave/background-picker
// plumbing so the two stay visually and behaviorally consistent.
type CardMode = 'registrationOpened' | 'eventsNextMonth';

export interface MatchingEvent {
    id: string;
    name: string;
    date: Dayjs;
    // Only set when the event's endDisplayDate differs from its start (a multi-day event) — the
    // single-date modes (registration-opened) never populate this.
    endDate?: Dayjs;
}

// Exported (alongside drawCard below) so the filtering/sorting/exclusion rules can be unit-tested
// directly, without going through a React render — jsdom has no real canvas 2d implementation to
// assert drawn content against (see EventSocialCardDialog.test.tsx's fakeCtx comment), so pulling
// the pure logic out of the component is what makes it testable at all.
export function filterRegistrationOpenedEvents(events: EventSummaryDto[], month: Dayjs): MatchingEvent[] {
    return events
        .filter((ev): ev is typeof ev & { registrationOpens: string } => !!ev.registrationOpens && dayjs(ev.registrationOpens).isSame(month, 'month'))
        .map(ev => ({ id: ev.id, name: ev.name, date: dayjs(ev.registrationOpens) }))
        .sort((a, b) => a.date.valueOf() - b.date.valueOf());
}

// #1992: events whose edition falls in (or overlaps, for multi-day events) the selected month.
// Cancelled, Hidden and Unlisted events never qualify, nor does an event whose upcoming edition is
// effectively cancelled (editionEffectiveCancelled is edition-level, independent of ev.status — an
// Active event can still have its relevant edition effectively cancelled). This exclusion rule is
// this view's own — it is not drawn from EventsListPage.tsx: EventsListPage.tsx:902,1021 only apply
// row styling (a background wash for Hidden/Unlisted rows, a "Cancelled" chip for
// editionEffectiveCancelled) rather than filtering anything out, and EventsListPage.tsx:312,347,511
// apply a narrower Cancelled-only rule (no Hidden/Unlisted check) used for its "needs attention"
// counts. A multi-day event's date range is [nextEditionDate, endDisplayDate ?? nextEditionDate];
// it qualifies if that range overlaps the selected month at all, even if only its end (or only its
// start) falls inside it.
export function filterNextMonthEvents(events: EventSummaryDto[], month: Dayjs): MatchingEvent[] {
    const monthStart = month.startOf('month');
    const monthEnd = month.endOf('month');
    return events
        .filter(ev => ev.status !== 'Cancelled' && ev.status !== 'Hidden' && ev.status !== 'Unlisted' && !ev.editionEffectiveCancelled)
        .filter((ev): ev is typeof ev & { nextEditionDate: string } => !!ev.nextEditionDate)
        .map(ev => {
            const start = dayjs(ev.nextEditionDate);
            const end = ev.endDisplayDate ? dayjs(ev.endDisplayDate) : start;
            return { ev, start, end };
        })
        .filter(({ start, end }) => end.valueOf() >= monthStart.valueOf() && start.valueOf() <= monthEnd.valueOf())
        .sort((a, b) => a.start.valueOf() - b.start.valueOf())
        .map(({ ev, start, end }) => ({
            id: ev.id,
            name: ev.name,
            date: start,
            endDate: end.isSame(start, 'day') ? undefined : end,
        }));
}

export function drawCard(
    canvas: HTMLCanvasElement,
    heading: string,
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
    const headingLines = wrapText(ctx, heading, W - 140);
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
        const dateLabel = ev.endDate ? `${ev.date.format('D MMM')} – ${ev.endDate.format('D MMM')}` : ev.date.format('D MMM');
        ctx.fillText(dateLabel, W / 2, y);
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

// #1993: builds the Instagram caption text shown alongside the rendered card. `events` is the
// full EventSummaryDto list from useEvents() — matchingEvents (MatchingEvent[]) carries no tags
// of its own (see MatchingEvent above), so each listed event's tags are read back off its full
// dto by matching on id. Mirrors drawCard's own date-label formatting (line 156) so the caption
// and the rendered image never disagree on how a date/date-range is written.
export function buildCaptionText(heading: string, matchingEvents: MatchingEvent[], events: EventSummaryDto[]): string {
    const eventsById = new Map(events.map(ev => [ev.id, ev]));
    const lines = [heading];
    const hashtags: string[] = [];
    const seenSlugs = new Set<string>();

    for (const ev of matchingEvents) {
        const dateLabel = ev.endDate ? `${ev.date.format('D MMM')} – ${ev.endDate.format('D MMM')}` : ev.date.format('D MMM');
        lines.push(`${ev.name} — ${dateLabel}`);

        for (const tag of eventsById.get(ev.id)?.tags ?? []) {
            if (seenSlugs.has(tag.slug)) continue;
            seenSlugs.add(tag.slug);
            hashtags.push(`#${tag.slug}`);
        }
    }

    if (hashtags.length > 0) {
        lines.push(hashtags.join(' '));
    }

    return lines.join('\n');
}

// Thumbnail tile for the background-image picker — shared by the "no background" tile and every
// PhotoGallery row so selection styling (border/ring) stays in one place.
//
// #2095: galleryId (not the gallery's raw `url`) is what the tile renders from — the picker used
// to render a plain <img src={g.url}> straight from the upstream host, which ORB silently blocks
// for a non-image Content-Type or a host that sends none (the same failure class #2060 already
// fixed for the canvas preview below). Routing through the same id-keyed proxy endpoint as that
// canvas loader keeps the two thumbnails — picker tile and rendered preview — in agreement about
// whether a given gallery's image is actually loadable, instead of the tile looking fine while the
// canvas silently fell back to the gradient.
function BackgroundTile({ label, galleryId, selected, onClick }: { label: string; galleryId: string | null; selected: boolean; onClick: () => void }) {
    const theme = useTheme();
    const [imageFailed, setImageFailed] = useState(false);
    const imageUrl = galleryId ? `${API_URL}/api/v1/media/photo-galleries/${galleryId}/image` : null;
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
                {imageUrl && !imageFailed ? (
                    <Box
                        component="img"
                        src={imageUrl}
                        alt={label}
                        onError={() => setImageFailed(true)}
                        sx={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                ) : imageUrl ? (
                    <BrokenImageIcon color="disabled" />
                ) : (
                    <Typography variant="caption" color="text.secondary" sx={{ textAlign: 'center', px: 0.5 }}>None</Typography>
                )}
            </Box>
        </Tooltip>
    );
}

export default function SocialMediaPage() {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [mode, setMode] = useState<CardMode>('registrationOpened');
    // Each mode keeps its own month state, per #1992 ("independent of the existing mode's month
    // picker state") — switching tabs doesn't reset or share the other mode's picked month.
    const [registrationMonth, setRegistrationMonth] = useState<Dayjs>(dayjs().startOf('month'));
    const [nextMonthMonth, setNextMonthMonth] = useState<Dayjs>(dayjs().add(1, 'month').startOf('month'));
    const month = mode === 'registrationOpened' ? registrationMonth : nextMonthMonth;
    const setMonth = mode === 'registrationOpened' ? setRegistrationMonth : setNextMonthMonth;
    const [backgroundId, setBackgroundId] = useState<string | null>(null);
    const [creditPhotographer, setCreditPhotographer] = useState(true);
    const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement | null>(null);
    // #1990 review: a non-CORS-friendly URL (PhotoGalleryManager's URL field has no host
    // restriction) makes the image load fail silently, so the card used to fall back to the
    // gradient with no indication anything was wrong — even though the picker thumbnail (a plain
    // <img>, unaffected by crossOrigin) still rendered it fine. This surfaces that failure.
    const [backgroundLoadError, setBackgroundLoadError] = useState(false);
    const [snackbar, setSnackbar] = useState('');
    // Defaults to 'success' since every pre-existing snackbar message ("Image saved!", "Caption
    // copied!") is a success toast — only the clipboard-write rejection path (below) ever sets
    // this to 'error'.
    const [snackbarSeverity, setSnackbarSeverity] = useState<'success' | 'error'>('success');

    const { events, loading: eventsLoading } = useEvents();
    const { galleries, loading: galleriesLoading } = usePhotoGalleriesList();

    const selectedGallery = useMemo<PhotoGalleryDto | null>(
        () => galleries.find(g => g.id === backgroundId) ?? null,
        [galleries, backgroundId],
    );

    const registrationOpenedEvents = useMemo(
        () => filterRegistrationOpenedEvents(events, registrationMonth),
        [events, registrationMonth],
    );
    const nextMonthEvents = useMemo(
        () => filterNextMonthEvents(events, nextMonthMonth),
        [events, nextMonthMonth],
    );

    const matchingEvents = mode === 'registrationOpened' ? registrationOpenedEvents : nextMonthEvents;

    const heading = mode === 'registrationOpened'
        ? `EVENTS THAT OPENED REGISTRATION IN ${month.format('MMMM YYYY').toUpperCase()}`
        : `EVENTS IN ${month.format('MMMM YYYY').toUpperCase()}`;
    // #1993: the caption block mirrors the canvas's own gate (matchingEvents.length > 0, below) —
    // it's only ever rendered when there's something to caption.
    const caption = useMemo(() => buildCaptionText(heading, matchingEvents, events), [heading, matchingEvents, events]);
    const filenamePrefix = mode === 'registrationOpened' ? 'registration-opened' : 'events-next-month';
    const emptyMessage = mode === 'registrationOpened'
        ? `No events opened registration in ${month.format('MMMM YYYY')}.`
        : `No events found in ${month.format('MMMM YYYY')}.`;

    // Load the selected background image into an HTMLImageElement whenever the pick changes —
    // crossOrigin is set before `src` so a CORS-enabled source doesn't taint the canvas and block
    // toBlob() later. Clearing backgroundImage back to null when the "None" tile is picked
    // happens in that tile's own onClick (below), not here — this effect only ever needs to
    // *set* an image, never reset one, which keeps it from calling setState synchronously on
    // every run (react-hooks/set-state-in-effect).
    //
    // #2060: src points at our own backend proxy (keyed by gallery id), not selectedGallery.url
    // directly. Many gallery rows store a sportmyndir.is URL, which sends no
    // Access-Control-Allow-Origin — the CORS-mode load above used to fail onerror for those even
    // though the plain <img> BackgroundTile thumbnail (unaffected by crossOrigin) rendered the
    // same URL fine. The proxy re-serves the bytes from our own origin with the CORS header set,
    // so crossOrigin='anonymous' now succeeds regardless of the upstream host's CORS posture.
    useEffect(() => {
        if (!selectedGallery) return;
        let cancelled = false;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { if (!cancelled) { setBackgroundImage(img); setBackgroundLoadError(false); } };
        img.onerror = () => { if (!cancelled) { setBackgroundImage(null); setBackgroundLoadError(true); } };
        img.src = `${API_URL}/api/v1/media/photo-galleries/${selectedGallery.id}/image`;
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
                heading,
                matchingEvents,
                backgroundImage,
                showCredit ? (selectedGallery?.photographerName ?? null) : null,
            );
        });
        return () => cancelAnimationFrame(frame);
    }, [matchingEvents, heading, backgroundImage, showCredit, selectedGallery]);

    const handleSave = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.toBlob(blob => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${filenamePrefix}-${month.format('YYYY-MM')}.png`;
            a.click();
            URL.revokeObjectURL(url);
            setSnackbarSeverity('success');
            setSnackbar('Image saved!');
        }, 'image/png');
    }, [filenamePrefix, month]);

    // #2067: writeText used to be fired-and-forgotten, so a rejected write (clipboard permission
    // denied, insecure context, etc.) still showed the success toast. Awaiting it lets the
    // rejection branch show a distinct error toast instead of a false "Caption copied!".
    const handleCopyCaption = useCallback(() => {
        navigator.clipboard.writeText(caption)
            .then(() => {
                setSnackbarSeverity('success');
                setSnackbar('Caption copied!');
            })
            .catch(() => {
                setSnackbarSeverity('error');
                setSnackbar('Could not copy caption to clipboard.');
            });
    }, [caption]);

    return (
        <Box sx={{ maxWidth: 1000, mx: 'auto', p: { xs: 1, sm: 3 } }}>
            <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 1 }}>
                <ShareIcon color="primary" />
                <Typography variant="h5" fontWeight={700}>Social Media</Typography>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Generate an Instagram-ready graphic of events that opened registration in a given
                month, or of events happening in an upcoming month.
            </Typography>

            <Tabs
                value={mode}
                onChange={(_, value: CardMode) => setMode(value)}
                variant="fullWidth"
                sx={{ mb: 3, borderBottom: 1, borderColor: 'divider' }}
            >
                <Tab value="registrationOpened" label="Registration Opened" sx={{ fontSize: { xs: '0.75rem', sm: '0.875rem' } }} />
                <Tab value="eventsNextMonth" label="Events Next Month" sx={{ fontSize: { xs: '0.75rem', sm: '0.875rem' } }} />
            </Tabs>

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
                                        galleryId={null}
                                        selected={backgroundId === null}
                                        onClick={() => { setBackgroundId(null); setBackgroundImage(null); setBackgroundLoadError(false); }}
                                    />
                                    {galleries.map(g => (
                                        <BackgroundTile
                                            key={g.id}
                                            label={g.photographerName ? `Photo by ${g.photographerName}` : 'Photo'}
                                            galleryId={g.id}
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
                            sx={{ minHeight: 44 }}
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
                            {emptyMessage}
                        </Alert>
                    ) : (
                        <>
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
                            <Paper variant="outlined" sx={{ p: 2, mt: 2, width: '100%', maxWidth: 400 }}>
                                <Typography variant="subtitle2" fontWeight={700} gutterBottom>Caption</Typography>
                                <Typography
                                    variant="body2"
                                    data-testid="social-media-caption"
                                    sx={{ whiteSpace: 'pre-wrap', color: 'text.secondary', mb: 1.5 }}
                                >
                                    {caption}
                                </Typography>
                                <Button
                                    variant="outlined"
                                    startIcon={<ContentCopyIcon />}
                                    onClick={handleCopyCaption}
                                    sx={{ minHeight: 44 }}
                                >
                                    Copy
                                </Button>
                            </Paper>
                        </>
                    )}
                </Box>
            </Box>

            <Snackbar
                open={!!snackbar}
                autoHideDuration={3000}
                onClose={() => setSnackbar('')}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
            >
                <Alert onClose={() => setSnackbar('')} severity={snackbarSeverity} sx={{ width: '100%' }}>
                    {snackbar}
                </Alert>
            </Snackbar>
        </Box>
    );
}
