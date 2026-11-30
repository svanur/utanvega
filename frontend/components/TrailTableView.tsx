import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, Link as RouterLink } from 'react-router-dom';
import {
    Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
    TableSortLabel, Paper, Typography, Chip, IconButton, Tooltip, Stack, Button,
} from '@mui/material';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import VideocamIcon from '@mui/icons-material/Videocam';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import NearMeIcon from '@mui/icons-material/NearMe';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import AllInclusiveIcon from '@mui/icons-material/AllInclusive';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import TrendingFlatIcon from '@mui/icons-material/TrendingFlat';
import ShowChartIcon from '@mui/icons-material/ShowChart';
import HorizontalRuleIcon from '@mui/icons-material/HorizontalRule';
import FilterHdrIcon from '@mui/icons-material/FilterHdr';
import { formatDistanceKm } from '../utils/geo';
import { getActivityIcon } from '../utils/getActivityIcon';
import { estimateDuration, estimateDurationMinutes } from '../utils/estimateDuration';
import type { Trail } from '../hooks/useTrails';

// #1948: sortField/sortDir are now owned by TrailList (shared with the URL `sort`/`dir` params and
// the list-view dropdown via utils/trailSort.ts) — TrailTableView is a fully controlled component.
interface TrailTableViewProps {
    trails: Trail[];
    favorites: string[];
    onToggleFavorite: (slug: string) => void;
    sortField: SortField;
    sortDir: SortDir;
    onSortChange: (field: SortField) => void;
}

export type SortField = 'name' | 'length' | 'elevationGain' | 'elevationLoss' | 'difficulty' | 'activityType' | 'distance' | 'location' | 'duration' | 'popularity';
export type SortDir = 'asc' | 'desc';

const DIFFICULTY_ORDER: Record<string, number> = { Easy: 0, Moderate: 1, Hard: 2, Expert: 3, Extreme: 4 };

const trailTypeI18nKey = (type: string) => {
    switch (type) {
        case 'Loop': return 'trail.loop';
        case 'OutAndBack': return 'trail.outAndBack';
        case 'PointToPoint': return 'trail.pointToPoint';
        default: return null;
    }
};

const getTerrainIcon = (type: string) => {
    switch (type) {
        case 'Flat': return <HorizontalRuleIcon sx={{ fontSize: 14 }} />;
        case 'Hilly': return <ShowChartIcon sx={{ fontSize: 14 }} />;
        case 'Mountainous': return <FilterHdrIcon sx={{ fontSize: 14 }} />;
        default: return undefined;
    }
};

const getTrailTypeIcon = (type: string) => {
    switch (type) {
        case 'Loop': return <AllInclusiveIcon sx={{ fontSize: 14 }} />;
        case 'OutAndBack': return <CompareArrowsIcon sx={{ fontSize: 14 }} />;
        case 'PointToPoint': return <TrendingFlatIcon sx={{ fontSize: 14 }} />;
        default: return undefined;
    }
};

function getDifficultyColor(d: string): 'success' | 'info' | 'warning' | 'error' | 'default' {
    switch (d) {
        case 'Easy': return 'success';
        case 'Moderate': return 'info';
        case 'Hard': return 'warning';
        case 'Expert': return 'error';
        case 'Extreme': return 'error';
        default: return 'default';
    }
}


const TrailTableView: React.FC<TrailTableViewProps> = ({ trails, favorites, onToggleFavorite, sortField, sortDir, onSortChange }) => {
    const { t } = useTranslation();
    const navigate = useNavigate();

    const sortedTrails = useMemo(() => {
        const dir = sortDir === 'asc' ? 1 : -1;
        return [...trails].sort((a, b) => {
            switch (sortField) {
                case 'name':
                    return dir * a.name.localeCompare(b.name, 'is');
                case 'length':
                    return dir * (a.length - b.length);
                case 'elevationGain':
                    return dir * (a.elevationGain - b.elevationGain);
                case 'elevationLoss':
                    return dir * (a.elevationLoss - b.elevationLoss);
                case 'difficulty': {
                    const da = DIFFICULTY_ORDER[a.difficulty] ?? 99;
                    const db = DIFFICULTY_ORDER[b.difficulty] ?? 99;
                    return dir * (da - db);
                }
                case 'activityType':
                    return dir * a.activityType.localeCompare(b.activityType);
                case 'distance': {
                    const da = a.distanceToUser ?? Infinity;
                    const db = b.distanceToUser ?? Infinity;
                    return dir * (da - db);
                }
                case 'location': {
                    const la = a.locations?.[0]?.name ?? '';
                    const lb = b.locations?.[0]?.name ?? '';
                    return dir * la.localeCompare(lb, 'is');
                }
                case 'duration': {
                    const da = estimateDurationMinutes(a.length, a.elevationGain, a.activityType) ?? Infinity;
                    const db = estimateDurationMinutes(b.length, b.elevationGain, b.activityType) ?? Infinity;
                    return dir * (da - db);
                }
                case 'popularity':
                    // Matches list view's 'popular' option (useTrails.ts) — missing viewCount counts as 0.
                    return dir * ((a.viewCount || 0) - (b.viewCount || 0));
                default:
                    return 0;
            }
        });
    }, [trails, sortField, sortDir]);

    const columns: { field: SortField; label: string; align?: 'left' | 'right' | 'center' }[] = [
        { field: 'name', label: t('trail.name', 'Name') },
        { field: 'length', label: t('trail.distance'), align: 'right' },
        { field: 'elevationGain', label: t('trail.gain'), align: 'right' },
        { field: 'elevationLoss', label: t('trail.loss'), align: 'right' },
        { field: 'difficulty', label: t('trail.difficulty') },
        { field: 'activityType', label: t('trail.activity') },
        { field: 'popularity', label: t('trail.popularity'), align: 'right' },
    ];

    return (
        <TableContainer component={Paper} elevation={1} sx={{ borderRadius: 2, width: '100%', overflowX: 'auto' }}>
            {/* #1958: minWidth now reflects the actual 10 data columns (was a stale 900 from before
                activityType/duration/location/distance/popularity existed). activityType and
                duration are also the two lowest-priority columns at narrow widths — hidden below
                the `sm` breakpoint via explicit sx display rules rather than left to implicit
                truncation, so a 375px viewport still scrolls (overflowX: 'auto' above), but over
                fewer, honestly-sized columns. See PR body for the full rationale. */}
            <Table size="small" sx={{ minWidth: { xs: 760, sm: 1050 } }}>
                <TableHead>
                    <TableRow>
                        <TableCell padding="checkbox" />
                        {columns.map(col => (
                            <TableCell
                                key={col.field}
                                align={col.align ?? 'left'}
                                sx={col.field === 'activityType' ? { display: { xs: 'none', sm: 'table-cell' } } : undefined}
                            >
                                <TableSortLabel
                                    active={sortField === col.field}
                                    direction={sortField === col.field ? sortDir : 'asc'}
                                    onClick={() => onSortChange(col.field)}
                                >
                                    {col.label}
                                </TableSortLabel>
                            </TableCell>
                        ))}
                        <TableCell align="right" sx={{ display: { xs: 'none', sm: 'table-cell' } }}>
                            <TableSortLabel active={sortField === 'duration'} direction={sortField === 'duration' ? sortDir : 'asc'} onClick={() => onSortChange('duration')}>
                                {t('filters.duration', 'Est. time')}
                            </TableSortLabel>
                        </TableCell>
                        <TableCell>
                            <TableSortLabel active={sortField === 'location'} direction={sortField === 'location' ? sortDir : 'asc'} onClick={() => onSortChange('location')}>
                                {t('trail.location', 'Location')}
                            </TableSortLabel>
                        </TableCell>
                        <TableCell align="right">
                            <TableSortLabel active={sortField === 'distance'} direction={sortField === 'distance' ? sortDir : 'asc'} onClick={() => onSortChange('distance')}>
                                {t('trail.nearMe', 'Near me')}
                            </TableSortLabel>
                        </TableCell>
                    </TableRow>
                </TableHead>
                <TableBody>
                    {sortedTrails.map((trail, idx) => {
                        const isFav = favorites.includes(trail.slug);
                        const primaryLocation = trail.locations?.[0]?.name;
                        const distKm = trail.distanceToUser;
                        return (
                            <TableRow
                                key={trail.id}
                                hover
                                sx={{
                                    cursor: 'pointer',
                                    '&:last-child td': { border: 0 },
                                    bgcolor: idx % 2 === 1 ? 'action.hover' : 'transparent',
                                }}
                                onClick={() => navigate(`/trails/${trail.slug}`)}
                            >
                                <TableCell padding="checkbox" onClick={e => e.stopPropagation()}>
                                    <Tooltip title={isFav ? t('trailCard.removeFavorite') : t('trailCard.addFavorite')}>
                                        <IconButton size="small" onClick={() => onToggleFavorite(trail.slug)}>
                                            {isFav ? <StarIcon fontSize="small" color="warning" /> : <StarBorderIcon fontSize="small" />}
                                        </IconButton>
                                    </Tooltip>
                                </TableCell>
                                <TableCell>
                                    <Stack direction="row" alignItems="flex-start" spacing={1}>
                                        <Stack alignItems="center" justifyContent="center" sx={{ pt: 0.25, flexShrink: 0 }}>
                                            {getActivityIcon(trail.activityType)}
                                        </Stack>
                                        <Stack spacing={0.5}>
                                            <Stack direction="row" alignItems="center" spacing={0.5}>
                                                <Typography variant="body2" fontWeight={700} noWrap sx={{ maxWidth: 200 }}>
                                                    <RouterLink to={`/trails/${trail.slug}`} onClick={e => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'inherit' }}>
                                                        {trail.name}
                                                    </RouterLink>
                                                </Typography>
                                                {trail.youtubeUrl && (
                                                    <Button
                                                        size="small"
                                                        variant="outlined"
                                                        component="a"
                                                        href={trail.youtubeUrl}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        startIcon={<VideocamIcon sx={{ fontSize: 14 }} color="error" />}
                                                        endIcon={<OpenInNewIcon sx={{ fontSize: 12 }} />}
                                                        onClick={e => e.stopPropagation()}
                                                        sx={{ textTransform: 'none', fontSize: '0.7rem', whiteSpace: 'nowrap', ml: 0.5 }}
                                                    >
                                                        360°
                                                    </Button>
                                                )}
                                            </Stack>
                                            <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                                                {trail.terrainType && (
                                                    <Chip icon={getTerrainIcon(trail.terrainType)} label={t(`trail.terrainType.${trail.terrainType}`, { defaultValue: trail.terrainType })} size="small" variant="outlined" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                )}
                                                {trail.trailType && trail.trailType !== 'Unknown' && trailTypeI18nKey(trail.trailType) && (
                                                    <Chip icon={getTrailTypeIcon(trail.trailType)} label={t(trailTypeI18nKey(trail.trailType)!)} size="small" variant="outlined" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                )}
                                            </Stack>
                                        </Stack>
                                    </Stack>
                                </TableCell>
                                <TableCell align="right">
                                    <Typography variant="body2">{(trail.length / 1000).toFixed(1)} km</Typography>
                                </TableCell>
                                <TableCell align="right">
                                    <Stack direction="row" alignItems="center" justifyContent="flex-end" spacing={0.25}>
                                        <TrendingUpIcon sx={{ fontSize: 13, color: 'success.main' }} />
                                        <Typography variant="body2">{Math.round(trail.elevationGain)} m</Typography>
                                    </Stack>
                                </TableCell>
                                <TableCell align="right">
                                    <Stack direction="row" alignItems="center" justifyContent="flex-end" spacing={0.25}>
                                        <TrendingDownIcon sx={{ fontSize: 13, color: 'error.main' }} />
                                        <Typography variant="body2">{Math.round(trail.elevationLoss)} m</Typography>
                                    </Stack>
                                </TableCell>
                                <TableCell>
                                    {trail.difficulty ? (
                                        <Chip label={t(`difficulty.${trail.difficulty.toLowerCase()}`, { defaultValue: trail.difficulty })} size="small" color={getDifficultyColor(trail.difficulty)} sx={{ height: 18, fontSize: '0.65rem' }} />
                                    ) : (
                                        <Typography variant="body2" color="text.secondary">—</Typography>
                                    )}
                                </TableCell>
                                <TableCell sx={{ display: { xs: 'none', sm: 'table-cell' } }}>
                                    {trail.activityType ? (
                                        <Chip icon={getActivityIcon(trail.activityType)} label={t(`trail.activityType.${trail.activityType}`, { defaultValue: trail.activityType })} size="small" color="primary" variant="outlined" sx={{ height: 18, fontSize: '0.65rem' }} />
                                    ) : (
                                        <Typography variant="body2" color="text.secondary">—</Typography>
                                    )}
                                </TableCell>
                                <TableCell align="right">
                                    <Typography variant="body2">{trail.viewCount || 0}</Typography>
                                </TableCell>
                                <TableCell align="right" sx={{ display: { xs: 'none', sm: 'table-cell' } }}>
                                    <Typography variant="body2" color="text.secondary" noWrap>
                                        {estimateDuration(trail.length, trail.elevationGain, trail.activityType) ?? '—'}
                                    </Typography>
                                </TableCell>
                                <TableCell>
                                    {primaryLocation ? (
                                        <Stack direction="row" alignItems="center" spacing={0.5}>
                                            <LocationOnIcon sx={{ fontSize: 14, color: 'text.secondary' }} />
                                            <Typography variant="body2" color="text.secondary" noWrap sx={{ maxWidth: 140 }}>
                                                {primaryLocation}
                                            </Typography>
                                        </Stack>
                                    ) : (
                                        <Typography variant="body2" color="text.secondary">—</Typography>
                                    )}
                                </TableCell>
                                <TableCell align="right">
                                    {distKm != null && distKm !== Infinity ? (
                                        <Stack direction="row" alignItems="center" justifyContent="flex-end" spacing={0.25}>
                                            <NearMeIcon sx={{ fontSize: 13, color: 'primary.main' }} />
                                            <Typography variant="body2" noWrap>{formatDistanceKm(distKm)}</Typography>
                                        </Stack>
                                    ) : (
                                        <Typography variant="body2" color="text.secondary">—</Typography>
                                    )}
                                </TableCell>
                            </TableRow>
                        );
                    })}
                    {sortedTrails.length === 0 && (
                        <TableRow>
                            <TableCell colSpan={11} align="center" sx={{ py: 4 }}>
                                <Typography color="text.secondary">{t('home.noTrailsFound', 'No trails found')}</Typography>
                            </TableCell>
                        </TableRow>
                    )}
                </TableBody>
            </Table>
        </TableContainer>
    );
};

export default TrailTableView;
