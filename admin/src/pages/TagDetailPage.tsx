import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams, useNavigate, Link as RouterLink } from 'react-router-dom';
import {
    Alert,
    Box,
    Button,
    Chip,
    CircularProgress,
    IconButton,
    InputAdornment,
    Paper,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    TextField,
    Tooltip,
    Typography,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import LockIcon from '@mui/icons-material/Lock';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import SaveIcon from '@mui/icons-material/Save';
import TranslateIcon from '@mui/icons-material/Translate';
import { useQueryClient } from '@tanstack/react-query';
import { useTags, TAGS_QUERY_KEY, type TagDto } from '../hooks/useTags';
import { useTrails, trailStatusLabel, type Trail } from '../hooks/useTrails';
import { useEvents, type EventSummaryDto } from '../hooks/useEvents';
import { apiFetch } from '../hooks/api';
import { useBackToList } from '../hooks/useBackToList';
import BilingualTextField from '../components/BilingualTextField';
import { BilingualLangProvider } from '../contexts/BilingualLangContext';
import { useTranslate } from '../hooks/useTranslate';
import { trimToUndefined } from '../utils/strings';

const PRESET_COLORS = [
    '#2196f3', '#4caf50', '#ff9800', '#f44336', '#9c27b0',
    '#00bcd4', '#ff5722', '#607d8b', '#795548', '#e91e63',
];

interface Props {
    onNotify: (message: ReactNode, severity?: 'success' | 'error') => void;
}

function getEventStatusColor(status: EventSummaryDto['status']): 'default' | 'success' | 'error' | 'warning' {
    if (status === 'Active') return 'success';
    if (status === 'Cancelled') return 'error';
    if (status === 'Unconfirmed') return 'warning';
    return 'default';
}

function getTrailStatusColor(status: Trail['status']): 'default' | 'success' | 'warning' {
    if (status === 'Published') return 'success';
    if (status === 'Flagged') return 'warning';
    return 'default';
}

function TagDetailPageInner({ onNotify }: Props) {
    const { slug = 'new' } = useParams<{ slug: string }>();
    const navigate = useNavigate();
    const handleBackToList = useBackToList('/tags');
    const isNew = slug === 'new';

    const queryClient = useQueryClient();
    const { tags, loading: tagsLoading, refresh } = useTags();
    const { trails, loading: trailsLoading } = useTrails();
    const { events, loading: eventsLoading } = useEvents();
    const { translate, translating } = useTranslate(msg => onNotify(msg, 'error'));

    const tag = isNew ? null : (tags.find(t => t.slug === slug) ?? null);

    const [name, setName] = useState('');
    const [nameEn, setNameEn] = useState('');
    const [color, setColor] = useState<string | null>(PRESET_COLORS[0]);
    const [localSlug, setLocalSlug] = useState('');
    const [slugUnlocked, setSlugUnlocked] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (tag) {
            setName(tag.name);
            setNameEn(tag.nameEn ?? '');
            setColor(tag.color);
            setLocalSlug(tag.slug);
            setSlugUnlocked(false);
        } else if (isNew) {
            setName('');
            setNameEn('');
            setColor(PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)]);
            setLocalSlug('');
            setSlugUnlocked(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tag?.id, isNew]);

    // Same useMemo-based derivation as OrganizerDetailPage's organizerEvents — client-side
    // filtering by tag slug since both useTrails()/useEvents() already carry a `tags` array
    // with `slug` (#2022), so no backend change is needed for this page.
    const tagTrails = useMemo(() =>
        tag ? trails.filter(t => t.tags?.some(tg => tg.slug === tag.slug)) : [],
        [trails, tag],
    );

    const tagEvents = useMemo(() =>
        tag ? events.filter(e => e.tags?.some(tg => tg.slug === tag.slug)) : [],
        [events, tag],
    );

    const handleSave = async () => {
        if (!name.trim()) return;
        setSaving(true);
        try {
            if (tag) {
                await apiFetch(`/api/v1/admin/tags/${tag.id}`, {
                    method: 'PUT',
                    body: JSON.stringify({
                        name,
                        nameEn: nameEn || undefined,
                        color,
                        slug: slugUnlocked ? trimToUndefined(localSlug) : undefined,
                    }),
                });
                onNotify(`Tag "${name}" updated`, 'success');
                refresh();
                if (slugUnlocked && localSlug && localSlug !== tag.slug) {
                    // Patch the cache before navigating, same as OrganizerDetailPage.tsx:178-184 —
                    // refresh() above only invalidates (async refetch), so without this the new
                    // route's `!isNew && !tag` guard would find the stale slug and 404 for a frame.
                    queryClient.setQueryData(TAGS_QUERY_KEY, (old: TagDto[] | undefined) =>
                        old?.map(t => t.id === tag.id ? { ...t, name, nameEn: nameEn || null, color, slug: localSlug } : t) ?? []
                    );
                    navigate(`/tags/${localSlug}`, { replace: true });
                }
            } else {
                const created = await apiFetch<{ id: string; name: string; slug: string; color: string | null }>('/api/v1/admin/tags', {
                    method: 'POST',
                    body: JSON.stringify({ name, nameEn: nameEn || undefined, color }),
                });
                onNotify(`Tag "${name}" created`, 'success');
                refresh();
                // Same cache-patch-before-navigate reasoning as the rename branch above: a brand
                // new tag isn't in the `tags` list yet when refresh()'s invalidation is still
                // in flight, and /tags/<new slug> would otherwise hit the "Tag not found" guard.
                queryClient.setQueryData(TAGS_QUERY_KEY, (old: TagDto[] | undefined) => [
                    ...(old ?? []),
                    { id: created.id, name: created.name, nameEn: nameEn || null, slug: created.slug, color: created.color, trailCount: 0, eventCount: 0 },
                ]);
                navigate(`/tags/${created.slug}`, { replace: true });
            }
        } catch {
            onNotify('Failed to save tag', 'error');
        } finally {
            setSaving(false);
        }
    };

    if (!isNew && tagsLoading) {
        return (
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}>
                <CircularProgress />
            </Box>
        );
    }

    if (!isNew && !tag) {
        return (
            <Alert severity="error" sx={{ mt: 2 }}>
                Tag not found.
                <Button size="small" sx={{ ml: 2 }} component={RouterLink} to="/tags">
                    Back to tags
                </Button>
            </Alert>
        );
    }

    return (
        <Box>
            {/* Breadcrumb */}
            <Stack direction="row" alignItems="center" spacing={0.5} sx={{ mb: 2 }}>
                <IconButton size="small" onClick={handleBackToList}>
                    <ArrowBackIcon fontSize="small" />
                </IconButton>
                <Typography
                    variant="body2"
                    color="text.secondary"
                    component={RouterLink}
                    to="/tags"
                    onClick={e => {
                        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        handleBackToList();
                    }}
                    sx={{ cursor: 'pointer', textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}
                >
                    Tags
                </Typography>
                <ChevronRightIcon sx={{ fontSize: 14, color: 'text.disabled' }} />
                <Typography variant="body2" fontWeight={500}>{tag ? tag.name : 'New Tag'}</Typography>
            </Stack>

            {/* Form card */}
            <Box sx={{ bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 2, p: 2.5, mb: 3 }}>
                <Typography variant="h5" fontWeight={600} sx={{ mb: 2 }}>{tag ? 'Edit Tag' : 'New Tag'}</Typography>

                <Stack spacing={2} sx={{ maxWidth: 480 }}>
                    <BilingualTextField
                        label="Tag Name"
                        fullWidth
                        valueIs={name}
                        valueEn={nameEn}
                        onChangeIs={setName}
                        onChangeEn={setNameEn}
                        autoFocus
                    />
                    {tag && (
                        <TextField
                            label="Slug"
                            value={localSlug}
                            onChange={e => setLocalSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-'))}
                            fullWidth
                            disabled={!slugUnlocked}
                            helperText={slugUnlocked ? 'Changing the slug breaks existing bookmarks and shared links.' : 'Lowercase letters, numbers and hyphens only'}
                            inputProps={{ style: { fontFamily: 'monospace' } }}
                            InputProps={{
                                endAdornment: (
                                    <InputAdornment position="end">
                                        <Tooltip title={slugUnlocked ? 'Lock slug' : 'Changing the slug will break existing bookmarks or shared links. Click to unlock.'}>
                                            <IconButton size="small" onClick={() => setSlugUnlocked(v => !v)} color={slugUnlocked ? 'warning' : 'default'}>
                                                {slugUnlocked ? <LockOpenIcon fontSize="small" /> : <LockIcon fontSize="small" />}
                                            </IconButton>
                                        </Tooltip>
                                    </InputAdornment>
                                ),
                            }}
                        />
                    )}

                    <Box>
                        <Typography variant="subtitle2" gutterBottom>Color</Typography>
                        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                            {PRESET_COLORS.map(c => (
                                <Box
                                    key={c}
                                    onClick={() => setColor(c)}
                                    sx={{
                                        width: 32, height: 32, borderRadius: '50%', backgroundColor: c, cursor: 'pointer',
                                        border: color === c ? '3px solid #000' : '2px solid transparent',
                                        '&:hover': { opacity: 0.8 },
                                    }}
                                />
                            ))}
                            <Box
                                onClick={() => setColor(null)}
                                sx={{
                                    width: 32, height: 32, borderRadius: '50%', backgroundColor: '#eee', cursor: 'pointer',
                                    border: !color ? '3px solid #000' : '2px solid transparent',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12,
                                }}
                            >
                                ∅
                            </Box>
                        </Box>
                    </Box>

                    {name && (
                        <Box>
                            <Typography variant="caption" color="text.secondary">Preview:</Typography>
                            <Box sx={{ mt: 0.5 }}>
                                <TagPreviewChip label={name} color={color} />
                            </Box>
                        </Box>
                    )}
                </Stack>

                <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 3, pt: 2, borderTop: 1, borderColor: 'divider' }}>
                    <Button
                        startIcon={translating ? <CircularProgress size={16} /> : <TranslateIcon />}
                        disabled={translating || !name.trim()}
                        onClick={async () => {
                            const [translatedNameEn] = await translate([name]);
                            setNameEn(translatedNameEn);
                        }}
                    >
                        Translate to EN
                    </Button>
                    <Stack direction="row" spacing={1}>
                        <Button onClick={handleBackToList}>Cancel</Button>
                        <Button
                            variant="contained"
                            startIcon={saving ? <CircularProgress size={16} color="inherit" /> : <SaveIcon />}
                            onClick={() => void handleSave()}
                            disabled={saving || !name.trim()}
                        >
                            {saving ? 'Saving...' : tag ? 'Update' : 'Create'}
                        </Button>
                    </Stack>
                </Stack>
            </Box>

            {/* Trails with this tag */}
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
                <Typography variant="h6" fontWeight={600}>Trails with this tag</Typography>
                <Typography component="span" variant="body2" color="text.secondary">
                    {trailsLoading ? '…' : tagTrails.length}
                </Typography>
            </Stack>

            {trailsLoading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                    <CircularProgress size={24} />
                </Box>
            ) : tagTrails.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>No trails carry this tag.</Typography>
            ) : (
                <TableContainer component={Paper} variant="outlined" sx={{ mb: 3 }}>
                    <Table size="small">
                        <TableHead>
                            <TableRow sx={{ '& th': { fontWeight: 700 } }}>
                                <TableCell>Name</TableCell>
                                <TableCell>Activity</TableCell>
                                <TableCell>Status</TableCell>
                                <TableCell align="right" />
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {tagTrails.map(trail => (
                                <TableRow
                                    key={trail.id}
                                    hover
                                    sx={{ cursor: 'pointer' }}
                                    onClick={() => navigate(`/trails/${trail.slug}`)}
                                >
                                    <TableCell>
                                        <Typography variant="body2" fontWeight={600}>{trail.name}</Typography>
                                    </TableCell>
                                    <TableCell>
                                        <Chip label={trail.activityType} size="small" variant="outlined" />
                                    </TableCell>
                                    <TableCell>
                                        <Chip label={trailStatusLabel(trail.status)} size="small" color={getTrailStatusColor(trail.status)} />
                                    </TableCell>
                                    <TableCell align="right">
                                        <Tooltip title="Open trail">
                                            <IconButton size="small" component={RouterLink} to={`/trails/${trail.slug}`} onClick={e => e.stopPropagation()}>
                                                <ChevronRightIcon fontSize="small" />
                                            </IconButton>
                                        </Tooltip>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </TableContainer>
            )}

            {/* Events with this tag */}
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
                <Typography variant="h6" fontWeight={600}>Events with this tag</Typography>
                <Typography component="span" variant="body2" color="text.secondary">
                    {eventsLoading ? '…' : tagEvents.length}
                </Typography>
            </Stack>

            {eventsLoading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                    <CircularProgress size={24} />
                </Box>
            ) : tagEvents.length === 0 ? (
                <Typography variant="body2" color="text.secondary">No events carry this tag.</Typography>
            ) : (
                <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                        <TableHead>
                            <TableRow sx={{ '& th': { fontWeight: 700 } }}>
                                <TableCell>Name</TableCell>
                                <TableCell>Activity</TableCell>
                                <TableCell>Status</TableCell>
                                <TableCell align="right" />
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {tagEvents.map(event => (
                                <TableRow
                                    key={event.id}
                                    hover
                                    sx={{ cursor: 'pointer' }}
                                    onClick={() => navigate(`/events/${event.slug}`)}
                                >
                                    <TableCell>
                                        <Typography variant="body2" fontWeight={600}>{event.name}</Typography>
                                    </TableCell>
                                    <TableCell>
                                        <Chip label={event.activityType} size="small" variant="outlined" />
                                    </TableCell>
                                    <TableCell>
                                        <Chip label={event.status} size="small" color={getEventStatusColor(event.status)} />
                                    </TableCell>
                                    <TableCell align="right">
                                        <Tooltip title="Open event">
                                            <IconButton size="small" component={RouterLink} to={`/events/${event.slug}`} onClick={e => e.stopPropagation()}>
                                                <ChevronRightIcon fontSize="small" />
                                            </IconButton>
                                        </Tooltip>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </TableContainer>
            )}
        </Box>
    );
}

function TagPreviewChip({ label, color }: { label: string; color: string | null }) {
    const theme = useTheme();
    return (
        <Chip
            label={label}
            sx={{ backgroundColor: color || undefined, color: color ? theme.palette.getContrastText(color) : undefined }}
            variant={color ? 'filled' : 'outlined'}
        />
    );
}

export default function TagDetailPage(props: Props) {
    return (
        <BilingualLangProvider>
            <TagDetailPageInner {...props} />
        </BilingualLangProvider>
    );
}
