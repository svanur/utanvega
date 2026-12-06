import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, Link as RouterLink } from 'react-router-dom';
import {
    Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
    TableSortLabel, Paper, Typography, Chip, IconButton, Tooltip, Stack,
    Collapse, Box, Skeleton, Button, alpha, useTheme, Link,
} from '@mui/material';
import { getTicketStatusColor, groupDistances, isAllSoldOut, isAllUnavailableForRegistration, hasRaceStarted, hasRegistrationClosed, isRegistrationRequired, isRegistrationRequiredForRace } from '../utils/ticketStatus';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import StraightenIcon from '@mui/icons-material/Straighten';
import TimerIcon from '@mui/icons-material/Timer';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import VideocamIcon from '@mui/icons-material/Videocam';
import CelebrationIcon from '@mui/icons-material/Celebration';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import type { EventSummary, EventDetail, RaceDto } from '../hooks/useEvents';
import { NewYearSplitterRows } from './NewYearSplitter';
import { API_URL, type TagInfo } from '../hooks/useTrails';
import { haversineKm, formatDistanceKm } from '../utils/geo';
import NearMeIcon from '@mui/icons-material/NearMe';
import EventDateBadge from './EventDateBadge';
import { getCountdownColor, getEventTypeColor, formatNextDate, getCountdownLabel, isEffectivelyCancelled, isOngoingPastDayTwo, flattenEventRows, filterRowsByMonths, filterRowsByWeekRange, getRowDaysUntil, type FlattenedEventRow } from '../utils/eventUtils';
import { ActivityIcons } from '../utils/activityIcon';
import { getActivityIcon } from '../utils/getActivityIcon';
import { useLocalize } from '../utils/localize';
import { useIcelandicHolidays } from '../hooks/useIcelandicHolidays';
import { useFeatureFlags } from '../hooks/useFeatureFlags';



// #1953: sortField/sortDir are now owned by RacesPage (shared with the URL `sort`/`dir` params and
// the list-view dropdown via utils/eventSort.ts) — EventTableView is a fully controlled component,
// mirroring TrailTableView's own #1948 shape.
interface EventTableViewProps {
    events: EventSummary[];
    userLocation: { lat: number; lng: number } | null;
    onToggleFavorite: (slug: string) => void;
    isFavoriteEvent: (slug: string) => boolean;
    // #1333: RacesPage's thisWeekOnly/nextWeekOnly keep a Series event once any one of its races
    // is in the target week, so flattenEventRows below still explodes every race into its own
    // row — this narrows back down to just the row(s) actually in range, same range RacesPage's
    // own list view applies, via the shared filterRowsByWeekRange. null when neither filter is
    // active (no-op).
    weekRange: { start: string; end: string } | null;
    // #1427: same narrowing as weekRange above, for RacesPage's month-pill filter — empty array
    // (no month filter active) is a no-op, same shape as filterRowsByMonths itself.
    months: number[];
    sortField: SortField;
    sortDir: SortDir;
    onSortChange: (field: SortField) => void;
    // #2016: gates the Tags column entirely (header + cells) rather than showing an empty column
    // when the flag is off — mirrors RacesPage's own tagsEnabled gate for the list view.
    tagsEnabled: boolean;
    // #2016: in-place toggle into RacesPage's filters.selectedTags — same callback RacesPage's
    // own tag-filter dropdown and list-view chips use, so a table-row chip click narrows the list
    // without navigating away.
    onToggleTag: (slug: string) => void;
}

// #2016: table rows cap visible tag chips and show a "+N" overflow chip instead of letting a
// heavily-tagged event grow row height — mobile-first requirement from the work order.
const MAX_VISIBLE_TABLE_TAGS = 2;

export type SortField = 'name' | 'daysUntil' | 'nextEditionDate' | 'locationName' | 'activityType' | 'type' | 'distance';
export type SortDir = 'asc' | 'desc';

const EventTableView: React.FC<EventTableViewProps> = ({ events, userLocation, onToggleFavorite, isFavoriteEvent, weekRange, months, sortField, sortDir, onSortChange, tagsEnabled, onToggleTag }) => {
    const { t } = useTranslation();
    const loc = useLocalize();
    const navigate = useNavigate();
    const theme = useTheme();
    const { getHolidays } = useIcelandicHolidays();
    const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
    const [detailCache, setDetailCache] = useState<Record<string, EventDetail>>({});
    const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
    const fetchedOrInFlightRef = useRef<Set<string>>(new Set());
    // Ticks every minute so the "days until" chip (and the registration-button gate that reads
    // it) rolls over at midnight for tabs left open — day-granularity means sub-minute freshness
    // isn't needed, so this stays cheap. Mirrors CompetitionDetailPage's currentTime pattern.
    const [nowMs, setNowMs] = useState(() => Date.now());
    useEffect(() => {
        const interval = setInterval(() => setNowMs(Date.now()), 60_000);
        return () => clearInterval(interval);
    }, []);

    const toggleExpand = useCallback((event: EventSummary) => {
        const id = event.id;
        setExpandedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) { next.delete(id); } else { next.add(id); }
            return next;
        });

        if (fetchedOrInFlightRef.current.has(id)) return;
        fetchedOrInFlightRef.current.add(id);
        setLoadingIds(prev => new Set(prev).add(id));
        fetch(`${API_URL}/api/v1/events/${encodeURIComponent(event.slug)}`)
            .then(res => res.ok ? res.json() as Promise<EventDetail> : null)
            .then(detail => { if (detail) setDetailCache(prev => ({ ...prev, [id]: detail })); })
            .finally(() => {
                setLoadingIds(prev => { const next = new Set(prev); next.delete(id); return next; });
            });
    }, []);

    // #2016: compact tags cell shared by both row kinds below — same chip styling as
    // RacesPage/TrailCard (filled+tag.color when set, outlined otherwise), capped at
    // MAX_VISIBLE_TABLE_TAGS with a "+N" overflow chip rather than letting the row grow. Only
    // called when tagsEnabled (callers gate the whole column), so no "no tags" branch needed for
    // the disabled case — the empty-tags case still renders the same "—" placeholder the other
    // columns use.
    const renderTagCell = useCallback((tags: TagInfo[] | null | undefined) => {
        if (!tags || tags.length === 0) return <Typography variant="body2" color="text.secondary">—</Typography>;
        const visible = tags.slice(0, MAX_VISIBLE_TABLE_TAGS);
        const overflow = tags.length - visible.length;
        return (
            <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ maxWidth: 150 }}>
                {visible.map(tag => (
                    <Chip
                        key={tag.slug}
                        label={loc(tag.name, tag.nameEn) ?? tag.name}
                        size="small"
                        onClick={(e) => { e.stopPropagation(); onToggleTag(tag.slug); }}
                        sx={{
                            backgroundColor: tag.color || undefined,
                            color: tag.color ? '#fff' : undefined,
                            fontSize: '0.65rem',
                            height: 20,
                            cursor: 'pointer',
                        }}
                        variant={tag.color ? 'filled' : 'outlined'}
                    />
                ))}
                {overflow > 0 && (
                    <Tooltip title={tags.slice(MAX_VISIBLE_TABLE_TAGS).map(tag => loc(tag.name, tag.nameEn) ?? tag.name).join(', ')}>
                        <Chip
                            label={`+${overflow}`}
                            size="small"
                            variant="outlined"
                            aria-label={t('races.table.moreTags', { count: overflow })}
                            sx={{ fontSize: '0.65rem', height: 20 }}
                        />
                    </Tooltip>
                )}
            </Stack>
        );
    }, [loc, onToggleTag, t]);

    const getDistanceKm = useCallback((e: EventSummary): number | null =>
        userLocation && e.gpxPointLat != null && e.gpxPointLng != null
            ? haversineKm(userLocation.lat, userLocation.lng, e.gpxPointLat, e.gpxPointLng)
            : null,
    [userLocation]);

    const sortedRows = useMemo((): FlattenedEventRow[] => {
        const dir = sortDir === 'asc' ? 1 : -1;
        const sorted = [...events].sort((a, b) => {
            switch (sortField) {
                case 'name':
                    return dir * (loc(a.name, a.nameEn) ?? a.name).localeCompare(loc(b.name, b.nameEn) ?? b.name, 'is');
                case 'daysUntil': {
                    const da = a.daysUntil ?? (dir > 0 ? Infinity : -Infinity);
                    const db = b.daysUntil ?? (dir > 0 ? Infinity : -Infinity);
                    return dir * ((da as number) - (db as number));
                }
                case 'nextEditionDate': {
                    const dateA = a.nextEditionDate ?? '';
                    const dateB = b.nextEditionDate ?? '';
                    if (!dateA && !dateB) return 0;
                    if (!dateA) return dir;
                    if (!dateB) return -dir;
                    return dir * dateA.localeCompare(dateB);
                }
                case 'type':
                    return dir * a.type.localeCompare(b.type);
                case 'locationName':
                    return dir * (a.locationName ?? '').localeCompare(b.locationName ?? '', 'is');
                case 'activityType':
                    return dir * a.activityType.localeCompare(b.activityType);
                case 'distance': {
                    const da = getDistanceKm(a);
                    const db = getDistanceKm(b);
                    if (da == null && db == null) return 0;
                    if (da == null) return 1;
                    if (db == null) return -1;
                    return dir * (da - db);
                }
                default:
                    return 0;
            }
        });

        // Spread into a fresh array before the in-place .sort() below — react-hooks/immutability
        // otherwise can't prove flattenEventRows()'s return value is safe to mutate here, and
        // (surprisingly) flags the unrelated lastYear/lastHolidayDate reassignment further down
        // this same component as a purity violation.
        // Table view has no separate "recently completed" section — a just-finished series race
        // needs to render as its own past row here, consistent with a non-series past event.
        const rows = [...flattenEventRows(sorted, true)];
        // Re-sort by individual race date when sorting by date fields
        if (sortField === 'daysUntil' || sortField === 'nextEditionDate') {
            rows.sort((a, b) => {
                const aDate = a.rowDate;
                const bDate = b.rowDate;
                if (!aDate && !bDate) return 0;
                if (!aDate) return dir;
                if (!bDate) return -dir;
                return dir * aDate.localeCompare(bDate);
            });
        }
        // #1333: spread into a fresh array for the same react-hooks/immutability reason as the
        // `rows` spread above — otherwise the lint rule can't prove this hook's return value is
        // safe, and (surprisingly) flags the unrelated lastYear/lastHolidayDate reassignment
        // further down this component as a purity violation.
        // #1427: same narrowing for the month-pill filter, mirroring RacesPage's flattenedUpcoming.
        return [...filterRowsByMonths(filterRowsByWeekRange(rows, weekRange), months)];
    }, [events, sortField, sortDir, getDistanceKm, loc, weekRange, months]);

    const columns: { field: SortField; label: string; align?: 'left' | 'right' | 'center' }[] = [
        { field: 'daysUntil', label: t('races.table.date', 'Date'), align: 'center' },
        { field: 'name', label: t('races.table.name', 'Name') },
    ];

    // +1 star, +1 expand, +4 manual headers (Distances, km away, Location, Links), +1 Tags
    // when tagsEnabled — kept in the column count so colSpan-ed rows (year/holiday dividers,
    // the expandable race-detail row) still span the full table width.
    const totalColumns = columns.length + 6 + (tagsEnabled ? 1 : 0);

    return (
        <TableContainer component={Paper} elevation={1} sx={{ borderRadius: 2, width: '100%', overflowX: 'auto' }}>
            <Table size="small" sx={{ minWidth: 750 }}>
                <TableHead>
                    <TableRow>
                        <TableCell sx={{ width: 40, p: 0.5 }} />
                        <TableCell sx={{ width: 40, p: 0.5 }} />
                        {columns.map(col => (
                            <TableCell key={col.field} align={col.align ?? 'left'}>
                                <TableSortLabel
                                    active={sortField === col.field}
                                    direction={sortField === col.field ? sortDir : 'asc'}
                                    onClick={() => onSortChange(col.field)}
                                >
                                    {col.label}
                                </TableSortLabel>
                            </TableCell>
                        ))}
                        <TableCell>{t('races.table.distances', 'Distances')}</TableCell>
                        {tagsEnabled && <TableCell>{t('filters.tags')}</TableCell>}
                        <TableCell>
                            <TableSortLabel active={sortField === 'locationName'} direction={sortField === 'locationName' ? sortDir : 'asc'} onClick={() => onSortChange('locationName')}>
                                {t('trail.location', 'Location')}
                            </TableSortLabel>
                        </TableCell>
                        <TableCell>
                            <TableSortLabel active={sortField === 'distance'} direction={sortField === 'distance' ? sortDir : 'asc'} onClick={() => onSortChange('distance')}>
                                {t('trail.nearMe', 'Near me')}
                            </TableSortLabel>
                        </TableCell>
                        <TableCell align="center">{t('races.table.links', 'Links')}</TableCell>
                    </TableRow>
                </TableHead>
                <TableBody>
                    {(() => {
                        let lastHolidayDate: string | null = null;
                        let lastYear: string | null = null;
                        return sortedRows.map((row, idx) => {
                        const rowDate = row.rowDate;
                        const rowYear = rowDate ? rowDate.slice(0, 4) : null;
                        // #1053: lastYear starts null, so it must be checked explicitly — otherwise
                        // the very first row (whatever year it happens to fall in) reads as a
                        // "transition" and wrongly shows the Year-begins divider.
                        const isYearTransition = rowYear !== null && lastYear !== null && rowYear !== lastYear;
                        const yearDivider = isYearTransition ? (() => {
                            const newYearDate = `${rowYear}-01-01`;
                            const newYearHolidays = getHolidays(newYearDate);
                            const months = t('races.months', { returnObjects: true }) as string[];
                            const showNewYearBanner = rowDate !== newYearDate && newYearHolidays.length > 0;
                            const bannerText = showNewYearBanner
                                ? '1. ' + months[0] + ' — ' + newYearHolidays.map(h => loc(h.name, h.nameEn) ?? h.name).join(' · ')
                                : undefined;
                            return (
                                <NewYearSplitterRows
                                    key={`year-${rowYear}`}
                                    year={rowYear}
                                    label={t('races.newYear', { year: rowYear })}
                                    colSpan={totalColumns}
                                    showBanner={showNewYearBanner}
                                    bannerText={bannerText}
                                />
                            );
                        })() : null;
                        if (rowYear) lastYear = rowYear;
                        const holidays = rowDate ? getHolidays(rowDate) : [];
                        const holidaySeparator = holidays.length > 0 && rowDate !== lastHolidayDate ? (() => {
                            lastHolidayDate = rowDate!;
                            const d = new Date(rowDate! + 'T00:00:00');
                            const months = t('races.months', { returnObjects: true }) as string[];
                            const dateLabel = `${d.getDate()}. ${months[d.getMonth()]}`;
                            return (
                                <TableRow key={`holiday-${rowDate}`} sx={{ bgcolor: alpha(theme.palette.warning.main, 0.12) }}>
                                    <TableCell colSpan={totalColumns} sx={{ py: 0.5, px: 2, borderBottom: 0 }}>
                                        <Stack direction="row" alignItems="center" gap={1}>
                                            <CelebrationIcon sx={{ fontSize: 15, color: 'warning.dark' }} />
                                            <Typography variant="caption" fontWeight={700} sx={{ color: 'warning.dark', letterSpacing: 0.3 }}>
                                                {dateLabel} — {holidays.map(h => loc(h.name, h.nameEn) ?? h.name).join(' · ')}
                                            </Typography>
                                        </Stack>
                                    </TableCell>
                                </TableRow>
                            );
                        })() : null;
                        if (row.kind === 'series-race') {
                            const { event, race } = row;
                            const raceDaysUntil = getRowDaysUntil(row, new Date(nowMs));
                            return (
                                <React.Fragment key={`${event.id}-${race.raceId}`}>
                                    {yearDivider}
                                    {holidaySeparator}
                                    <TableRow
                                        hover
                                        sx={{ cursor: 'pointer', bgcolor: idx % 2 === 1 ? 'action.hover' : 'transparent' }}
                                        onClick={() => navigate(`/events/${event.slug}`)}
                                >
                                    <TableCell sx={{ p: 0.5 }} />
                                    <TableCell sx={{ p: 0.5 }} onClick={e => e.stopPropagation()}>
                                        <Tooltip title={isFavoriteEvent(event.slug) ? t('races.removeFavorite') : t('races.addFavorite')}>
                                            <IconButton size="small" onClick={() => onToggleFavorite(event.slug)}>
                                                {isFavoriteEvent(event.slug) ? <StarIcon fontSize="small" color="warning" /> : <StarBorderIcon fontSize="small" />}
                                            </IconButton>
                                        </Tooltip>
                                    </TableCell>
                                    <TableCell align="center">
                                        {race.dateOfRace ? (
                                            <Stack alignItems="center" spacing={0.5}>
                                                <Typography variant="body2" noWrap>
                                                    {formatNextDate(race.dateOfRace, t)}
                                                </Typography>
                                                <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap" justifyContent="center">
                                                    <EventDateBadge dateStr={race.dateOfRace} />
                                                    {raceDaysUntil !== null && (
                                                        <Chip
                                                            label={getCountdownLabel(raceDaysUntil, t)}
                                                            size="small"
                                                            color={getCountdownColor(raceDaysUntil)}
                                                            variant="outlined"
                                                            sx={{ height: 20, fontSize: '0.68rem' }}
                                                        />
                                                    )}
                                                </Stack>
                                            </Stack>
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>
                                    <TableCell>
                                        <Stack direction="row" alignItems="flex-start" spacing={0.5}>
                                            <ActivityIcons activityTypes={event.activityTypes} activityType={event.activityType} />
                                            <Stack spacing={0.25}>
                                                <Typography variant="body2" fontWeight={700} noWrap sx={{ maxWidth: 280 }}>
                                                    <RouterLink to={`/events/${event.slug}`} onClick={e => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'inherit' }}>
                                                        {loc(event.name, event.nameEn) ?? event.name}
                                                        {' '}
                                                        <svg width="6" height="6" viewBox="0 0 24 24" style={{ display: 'inline', verticalAlign: 'middle', marginBottom: 1, opacity: 0.5 }}><circle cx="12" cy="12" r="8" fill="currentColor" /></svg>
                                                        {' '}
                                                        {loc(race.raceName, race.raceNameEn) ?? race.raceName}
                                                    </RouterLink>
                                                </Typography>
                                                <Chip label={t(`races.eventTypes.Series`, 'Series')} size="small" color={getEventTypeColor('Series')} variant="outlined" sx={{ fontSize: '0.65rem', height: 18, alignSelf: 'flex-start' }} />
                                            </Stack>
                                        </Stack>
                                    </TableCell>
                                    <TableCell>
                                        {race.distanceLabel ? (
                                            <Chip label={race.distanceLabel} size="small" variant="outlined" color={getTicketStatusColor(race.ticketStatus)} />
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>
                                    {tagsEnabled && <TableCell>{renderTagCell(event.tags)}</TableCell>}
                                    <TableCell>
                                        {event.locationName ? (
                                            <Stack direction="row" alignItems="center" spacing={0.5}>
                                                <LocationOnIcon sx={{ fontSize: 14, color: 'text.secondary' }} />
                                                <Typography variant="body2" color="text.secondary" noWrap sx={{ maxWidth: 130 }}>{event.locationName}</Typography>
                                            </Stack>
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>
                                    {(() => {
                                        const km = getDistanceKm(event);
                                        return (
                                            <TableCell>
                                                {km != null ? (
                                                    <Stack direction="row" alignItems="center" spacing={0.5}>
                                                        <NearMeIcon sx={{ fontSize: 13, color: 'primary.main' }} />
                                                        <Typography variant="body2" noWrap>{formatDistanceKm(km)}</Typography>
                                                    </Stack>
                                                ) : (
                                                    <Tooltip title={userLocation ? t('races.nearMe.noGps') : t('races.nearMe.enableLocation')}>
                                                        <Typography variant="body2" color="text.secondary" sx={{ cursor: 'help' }}>—</Typography>
                                                    </Tooltip>
                                                )}
                                            </TableCell>
                                        );
                                    })()}
                                    <TableCell align="center">
                                        {race.registrationUrl && !hasRaceStarted(race.dateOfRace, race.startTime, new Date(nowMs)) && isRegistrationRequiredForRace(race.ticketStatus) ? (
                                            <Button size="small" variant="contained" href={race.registrationUrl} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />} onClick={(e) => e.stopPropagation()} sx={{ textTransform: 'none', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
                                                {t('races.register', 'Register')}
                                            </Button>
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>
                                </TableRow>
                                </React.Fragment>
                            );
                        }

                        const { event } = row;
                        const isExpanded = expandedIds.has(event.id);
                        const detail = detailCache[event.id];
                        const isLoading = loadingIds.has(event.id);
                        const nextEdition = detail?.editions.find(ed => ed.date === event.nextEditionDate)
                            ?? detail?.editions[0];
                        const races = nextEdition?.races ?? [];

                        return (
                            <React.Fragment key={event.id}>
                                {holidaySeparator}
                                <TableRow
                                    hover
                                    sx={{
                                        cursor: 'pointer',
                                        '& td': { borderBottom: isExpanded ? 0 : undefined },
                                        bgcolor: event.type === 'Advertisement'
                                            ? 'rgba(255, 193, 7, 0.08)'
                                            : idx % 2 === 1 ? 'action.hover' : 'transparent',
                                        ...(isEffectivelyCancelled(event) && { opacity: 0.6 }),
                                    }}
                                    onClick={() => navigate(`/events/${event.slug}`)}
                                >
                                    <TableCell sx={{ p: 0.5 }}>
                                        <IconButton
                                            size="small"
                                            onClick={(e) => { e.stopPropagation(); toggleExpand(event); }}
                                            aria-label={isExpanded ? t('common.collapse', 'Collapse') : t('common.expand', 'Expand')}
                                        >
                                            {isExpanded ? <KeyboardArrowUpIcon fontSize="small" /> : <KeyboardArrowDownIcon fontSize="small" />}
                                        </IconButton>
                                    </TableCell>
                                    <TableCell sx={{ p: 0.5 }} onClick={e => e.stopPropagation()}>
                                        <Tooltip title={isFavoriteEvent(event.slug) ? t('races.removeFavorite') : t('races.addFavorite')}>
                                            <IconButton size="small" onClick={() => onToggleFavorite(event.slug)}>
                                                {isFavoriteEvent(event.slug) ? <StarIcon fontSize="small" color="warning" /> : <StarBorderIcon fontSize="small" />}
                                            </IconButton>
                                        </Tooltip>
                                    </TableCell>
                                    {/* Date — merged countdown + date + weekday badge */}
                                    <TableCell align="center">
                                        {(event.displayDate ?? event.nextEditionDate) ? (
                                            <Stack alignItems="center" spacing={0.5}>
                                                <Typography variant="body2" noWrap>
                                                    {formatNextDate((event.displayDate ?? event.nextEditionDate)!, t)}
                                                </Typography>
                                                <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap" justifyContent="center">
                                                    <EventDateBadge dateStr={(event.displayDate ?? event.nextEditionDate)!} endDateStr={event.endDisplayDate} />
                                                    {event.daysUntil !== null && !isEffectivelyCancelled(event) && (
                                                        <Chip
                                                            label={
                                                                isOngoingPastDayTwo(event.daysUntil, event.displayDate, event.endDisplayDate) ? t('races.ongoing')
                                                                : getCountdownLabel(event.daysUntil, t)
                                                            }
                                                            size="small"
                                                            color={getCountdownColor(event.daysUntil)}
                                                            variant="outlined"
                                                            sx={{ height: 20, fontSize: '0.68rem' }}
                                                        />
                                                    )}
                                                </Stack>
                                                {/* #1926 review round 4: same gate as the Links-column chip used to carry — moved here
                                                    (and alongside RacesPage's list-view equivalent) so the info is read with the date it
                                                    refers to, not mixed in among registration/results/video links. Filled, not outlined,
                                                    to match the list-view pill (blue bg, white text) instead of the Links column's old
                                                    outlined style. */}
                                                {isAllUnavailableForRegistration(event.distances) && event.registrationStatus === 'NotStarted' && event.registrationOpens && (
                                                    <Chip
                                                        label={t('races.registrationOpensOn', { date: formatNextDate(event.registrationOpens.slice(0, 10), t) })}
                                                        size="small"
                                                        color="info"
                                                        sx={{ fontSize: '0.65rem', height: 20 }}
                                                    />
                                                )}
                                            </Stack>
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>

                                    {/* Name — activity icon + type pill below */}
                                    <TableCell>
                                        <Stack direction="row" alignItems="flex-start" spacing={0.5}>
                                            <ActivityIcons activityTypes={event.activityTypes} activityType={event.activityType} />
                                            <Stack spacing={0.25}>
                                                <Stack direction="row" alignItems="center" spacing={0.5}>
                                                    <Typography
                                                        variant="body2"
                                                        fontWeight={700}
                                                        noWrap
                                                        sx={{
                                                            maxWidth: 220,
                                                            ...(isEffectivelyCancelled(event) && { textDecoration: 'line-through' }),
                                                        }}
                                                    >
                                                        <RouterLink to={`/events/${event.slug}`} onClick={e => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'inherit' }}>
                                                            {loc(event.name, event.nameEn) ?? event.name}
                                                        </RouterLink>
                                                    </Typography>
                                                    {event.type === 'Advertisement' && (
                                                        <Chip label={t('races.eventTypes.Advertisement', 'Sponsored')} size="small" color="warning" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                    )}
                                                    {isEffectivelyCancelled(event) && (
                                                        <Chip label={t('races.statusCancelled')} size="small" color="error" sx={{ height: 18, fontSize: '0.65rem' }} />
                                                    )}
                                                </Stack>
                                                {event.type !== 'Advertisement' && (
                                                    <Chip label={t(`races.eventTypes.${event.type}`, event.type)} size="small" color={getEventTypeColor(event.type)} variant="outlined" sx={{ fontSize: '0.65rem', height: 18, alignSelf: 'flex-start' }} />
                                                )}
                                            </Stack>
                                        </Stack>
                                    </TableCell>

                                    {/* Distances */}
                                    <TableCell>
                                        {event.distances && event.distances.length > 0 ? (
                                            <Stack direction="row" flexWrap="wrap" gap={0.5}>
                                                {groupDistances(event.distances).map((d, i) => (
                                                    <Tooltip key={i} title={d.ticketStatus && d.ticketStatus !== 'Available' ? t(`races.ticketStatus.${d.ticketStatus}`, d.ticketStatus) : ''}>
                                                        <Chip
                                                            label={d.count > 1 ? `${d.count} × ${d.label}` : d.label}
                                                            size="small"
                                                            variant="outlined"
                                                            clickable
                                                            color={getTicketStatusColor(d.ticketStatus)}
                                                            onClick={(e) => { e.stopPropagation(); navigate(`/events/${event.slug}`); }}
                                                        />
                                                    </Tooltip>
                                                ))}
                                            </Stack>
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>

                                    {/* Tags */}
                                    {tagsEnabled && <TableCell>{renderTagCell(event.tags)}</TableCell>}

                                    {/* Location */}
                                    <TableCell>
                                        {event.locationName ? (
                                            <Stack direction="row" alignItems="center" spacing={0.5}>
                                                <LocationOnIcon sx={{ fontSize: 14, color: 'text.secondary' }} />
                                                <Typography variant="body2" color="text.secondary" noWrap sx={{ maxWidth: 130 }}>
                                                    {event.locationName}
                                                </Typography>
                                            </Stack>
                                        ) : (
                                            <Typography variant="body2" color="text.secondary">—</Typography>
                                        )}
                                    </TableCell>

                                    {/* Distance to user */}
                                    {(() => {
                                        const km = getDistanceKm(event);
                                        return (
                                            <TableCell>
                                                {km != null ? (
                                                    <Stack direction="row" alignItems="center" spacing={0.5}>
                                                        <NearMeIcon sx={{ fontSize: 13, color: 'primary.main' }} />
                                                        <Typography variant="body2" noWrap>{formatDistanceKm(km)}</Typography>
                                                    </Stack>
                                                ) : (
                                                    <Tooltip title={userLocation ? t('races.nearMe.noGps') : t('races.nearMe.enableLocation')}>
                                                        <Typography variant="body2" color="text.secondary" sx={{ cursor: 'help' }}>—</Typography>
                                                    </Tooltip>
                                                )}
                                            </TableCell>
                                        );
                                    })()}

                                    {/* Links */}
                                    <TableCell align="center">
                                        <Stack alignItems="center" spacing={0.5}>
                                            {event.registrationUrl && event.daysUntil != null && event.daysUntil >= 0 && isRegistrationRequired(event.registrationStatus) ? (
                                                isAllSoldOut(event.distances) ? (
                                                    <Chip
                                                        label={t('races.ticketStatus.SoldOut', 'Sold out')}
                                                        size="small"
                                                        color="error"
                                                        variant="outlined"
                                                    />
                                                ) : isAllUnavailableForRegistration(event.distances) ? null : (
                                                    <Button
                                                        size="small"
                                                        variant="contained"
                                                        href={event.registrationUrl}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
                                                        onClick={(e) => e.stopPropagation()}
                                                        sx={{ textTransform: 'none', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                                                    >
                                                        {t('races.register', 'Register')}
                                                    </Button>
                                                )
                                            ) : event.resultsUrl && event.daysUntil != null && event.daysUntil < 0 ? (
                                                <Button
                                                    size="small"
                                                    variant="outlined"
                                                    color="success"
                                                    href={event.resultsUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
                                                    onClick={(e) => e.stopPropagation()}
                                                    sx={{ textTransform: 'none', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                                                >
                                                    {t('races.results', 'Results')}
                                                </Button>
                                            ) : null}
                                            {event.youtubeUrl && (
                                                <Button
                                                    size="small"
                                                    variant="outlined"
                                                    href={event.youtubeUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    startIcon={<VideocamIcon sx={{ fontSize: 14 }} color="error" />}
                                                    endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
                                                    onClick={(e) => e.stopPropagation()}
                                                    sx={{ textTransform: 'none', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                                                >
                                                    360°
                                                </Button>
                                            )}
                                            {!event.registrationUrl && !event.resultsUrl && !event.youtubeUrl && (
                                                <Typography variant="body2" color="text.secondary">—</Typography>
                                            )}
                                        </Stack>
                                    </TableCell>
                                </TableRow>

                                {/* Expandable race detail row */}
                                <TableRow sx={{ bgcolor: idx % 2 === 1 ? 'action.hover' : 'transparent' }}>
                                    <TableCell colSpan={totalColumns} sx={{ py: 0, px: 0, borderBottom: isExpanded ? undefined : 0 }}>
                                        <Collapse in={isExpanded} timeout="auto" unmountOnExit>
                                            <Box sx={{ px: 3, py: 1.5 }}>
                                                {isLoading || (!detail && isExpanded) ? (
                                                    <Stack spacing={1}>
                                                        <Skeleton variant="rectangular" width="60%" height={32} />
                                                        <Skeleton variant="rectangular" width="40%" height={32} />
                                                    </Stack>
                                                ) : races.length > 0 ? (
                                                    <Stack spacing={1}>
                                                        <Typography variant="caption" color="text.secondary" fontWeight={600} sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>
                                                            {t('races.table.races', 'Races')} — {nextEdition?.title || nextEdition?.date || nextEdition?.year}
                                                        </Typography>
                                                        <Stack direction="row" flexWrap="wrap" gap={1}>
                                                            {races.map(race => (
                                                                <RaceChipCard key={race.id} race={race} editionDate={nextEdition?.date ?? null} eventActivityType={event.activityType} registrationCloses={event.registrationCloses} />
                                                            ))}
                                                        </Stack>
                                                    </Stack>
                                                ) : (
                                                    <Typography variant="body2" color="text.secondary" sx={{ py: 0.5 }}>
                                                        {t('races.table.noRaces', 'No races for this edition')}
                                                    </Typography>
                                                )}
                                            </Box>
                                        </Collapse>
                                    </TableCell>
                                </TableRow>
                            </React.Fragment>
                        );
                    });
                    })()}
                    {sortedRows.length === 0 && (
                        <TableRow>
                            <TableCell colSpan={totalColumns} align="center" sx={{ py: 4 }}>
                                <Typography color="text.secondary">{t('races.noResults', 'No events found')}</Typography>
                            </TableCell>
                        </TableRow>
                    )}
                </TableBody>
            </Table>
        </TableContainer>
    );
};

// Compact race card shown inside the expanded row
function RaceChipCard({ race, editionDate, eventActivityType, registrationCloses }: { race: RaceDto; editionDate?: string | null; eventActivityType?: string; registrationCloses?: string | null }) {
    const { t, i18n } = useTranslation();
    const loc = useLocalize();
    const navigate = useNavigate();
    const { isEnabled } = useFeatureFlags();
    const resolvedActivityType = race.activityType ?? eventActivityType ?? null;
    const isResaleActivityType = resolvedActivityType === 'Running' || resolvedActivityType === 'TrailRunning';
    const cutoffHours = race.cutoffMinutes ? Math.floor(race.cutoffMinutes / 60) : null;
    const cutoffMins = race.cutoffMinutes ? race.cutoffMinutes % 60 : null;
    const hasTrail = !!race.trailSlug;

    const dateStr = race.dateOfRace ?? editionDate ?? null;
    const formattedDate = dateStr
        ? new Date(dateStr + 'T00:00:00').toLocaleDateString(i18n.language === 'is' ? 'is-IS' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
        : null;

    return (
        <Paper
            variant="outlined"
            onClick={hasTrail ? () => navigate(`/trails/${race.trailSlug}`) : undefined}
            sx={{
                px: 1.5, py: 1, borderRadius: 1.5, minWidth: 140, maxWidth: 260,
                cursor: hasTrail ? 'pointer' : 'default',
                '&:hover': hasTrail ? { borderColor: 'primary.main', bgcolor: 'action.hover' } : {},
            }}
        >
            <Stack spacing={0.5}>
                <Typography variant="body2" fontWeight={600} noWrap>
                    {loc(race.name, race.nameEn) ?? race.name}
                    {race.trailName && (
                        <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>
                            {' · '}{race.trailName}
                        </Box>
                    )}
                </Typography>
                {formattedDate && (
                    <Typography variant="caption" color="text.secondary">
                        {formattedDate}
                    </Typography>
                )}
                {(race.trailDifficulty || race.trailTerrainType || race.trailActivityType) && (
                    <Stack direction="row" flexWrap="wrap" gap={0.5} alignItems="center">
                        {race.trailDifficulty && (
                            <Chip
                                label={t(`difficulty.${race.trailDifficulty.toLowerCase()}`, race.trailDifficulty)}
                                size="small"
                                variant="outlined"
                                sx={{ height: 20, fontSize: '0.65rem' }}
                            />
                        )}
                        {race.trailTerrainType && (
                            <Chip
                                label={t(`trail.terrainType.${race.trailTerrainType}`, { defaultValue: race.trailTerrainType })}
                                size="small"
                                variant="outlined"
                                sx={{ height: 20, fontSize: '0.65rem' }}
                            />
                        )}
                        {race.trailActivityType && (
                            <Chip
                                icon={getActivityIcon(race.trailActivityType)}
                                label={t(`difficulty.${race.trailActivityType.charAt(0).toLowerCase() + race.trailActivityType.slice(1)}`, race.trailActivityType)}
                                size="small"
                                variant="outlined"
                                color="primary"
                                sx={{ height: 20, fontSize: '0.65rem' }}
                            />
                        )}
                    </Stack>
                )}
                <Stack direction="row" flexWrap="wrap" gap={0.5} alignItems="center">
                    {race.distanceLabel && (
                        <Tooltip title={t('races.raceDistance', 'Race distance')}>
                            <Chip
                                icon={<StraightenIcon sx={{ fontSize: 14 }} />}
                                label={race.distanceLabel}
                                size="small"
                                variant="outlined"
                                sx={{ height: 22, fontSize: '0.7rem' }}
                            />
                        </Tooltip>
                    )}
                    {cutoffHours != null && (
                        <Tooltip title={t('races.table.cutoff', 'Cutoff time')}>
                            <Chip
                                icon={<TimerIcon sx={{ fontSize: 14 }} />}
                                label={cutoffMins ? `${cutoffHours}h${cutoffMins}m` : `${cutoffHours}h`}
                                size="small"
                                variant="outlined"
                                sx={{ height: 22, fontSize: '0.7rem' }}
                            />
                        </Tooltip>
                    )}
                    {race.itraPoints != null && (
                        <Tooltip title={`ITRA ${race.itraPoints}`}>
                            <img
                                src={`/images/itra-${race.itraPoints}.png`}
                                alt={`ITRA ${race.itraPoints}`}
                                style={{ height: 20, verticalAlign: 'middle' }}
                            />
                        </Tooltip>
                    )}
                    {race.ticketStatus && race.ticketStatus !== 'Available' && (
                        <Tooltip title={t('races.ticketStatusLabel', 'Registration status')}>
                            <Chip
                                label={t(`races.ticketStatus.${race.ticketStatus}`, race.ticketStatus)}
                                size="small"
                                color={getTicketStatusColor(race.ticketStatus)}
                                sx={{ height: 22, fontSize: '0.7rem' }}
                            />
                        </Tooltip>
                    )}
                    {race.ticketStatus === 'SoldOut'
                        && isEnabled('resale_tickets', false)
                        && isResaleActivityType
                        && !hasRegistrationClosed(registrationCloses) && (
                        <Link
                            href={t('races.table.resaleHref')}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="caption"
                            sx={{ height: 22, lineHeight: '22px', fontSize: '0.7rem' }}
                            onClick={e => e.stopPropagation()}
                        >
                            {t('races.table.resaleLink', 'Ticket resale')}
                        </Link>
                    )}
                </Stack>
            </Stack>
        </Paper>
    );
}

export default EventTableView;
