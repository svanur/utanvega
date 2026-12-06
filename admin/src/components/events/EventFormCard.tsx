import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  alpha,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  FormHelperText,
  IconButton,
  InputLabel,
  Menu,
  MenuItem,
  Paper,
  Select,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import dayjs from 'dayjs';
import AddIcon from '@mui/icons-material/Add';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlank from '@mui/icons-material/CheckBoxOutlineBlank';
import ClearIcon from '@mui/icons-material/Clear';
import DeleteIcon from '@mui/icons-material/Delete';
import TagIcon from '@mui/icons-material/LocalOffer';
import LockIcon from '@mui/icons-material/Lock';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import MapIcon from '@mui/icons-material/Map';
import MyLocationIcon from '@mui/icons-material/MyLocation';
import ShareIcon from '@mui/icons-material/Share';
import TranslateIcon from '@mui/icons-material/Translate';
import { useLocations, type LocationType } from '../../hooks/useLocations';
import { useOrganizers } from '../../hooks/useOrganizers';
import { useTags, type TagDto } from '../../hooks/useTags';
import EventSocialCardDialog from './EventSocialCardDialog';
import GpxMapPicker from '../GpxMapPicker';
import type {
  ActivityType,
  AlertSeverity,
  DayOfWeek,
  EventDetailDto,
  EventStatus,
  EventTagInfo,
  EventType,
  ScheduleRule,
  ScheduleType,
  SocialLink,
  UpdateEventInput,
} from '../../hooks/useEvents';
import type { Trail } from '../../hooks/useTrails';
import { useTranslate } from '../../hooks/useTranslate';
import { usePageShortcuts } from '../../hooks/usePageShortcuts';
import { trimToUndefined, parseCoordPaste } from '../../utils/strings';
import BilingualTextField from '../BilingualTextField';
import BilingualLangToggle from '../BilingualLangToggle';
import { BilingualLangProvider } from '../../contexts/BilingualLangContext';

const EVENT_TYPES: EventType[] = ['Race', 'Series', 'Social', 'Advertisement', 'Festival', 'Other'];
const ACTIVITY_TYPES: ActivityType[] = ['TrailRunning', 'Running', 'Cycling', 'Hiking', 'FunRun', 'ObstacleCourse', 'CrossCountryRun', 'Swim', 'Canicross', 'IronMan', 'Other'];
const EVENT_STATUSES: EventStatus[] = ['Hidden', 'Unconfirmed', 'Active', 'Cancelled', 'Unlisted'];
const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  Unconfirmed: 'Unconfirmed',
  Active: 'Active',
  Cancelled: 'Cancelled',
  Hidden: 'Draft — hidden from all',
  Unlisted: 'Unlisted — view by URL',
};
const ALERT_SEVERITIES: AlertSeverity[] = ['info', 'success', 'warning', 'error'];
// #1414: Location types broad enough that climate data resolved from their Center is an
// estimate, not tied to an event's exact spot — mirrors GetEventClimateQuery.cs's IsApproximate.
const BROAD_LOCATION_TYPES: LocationType[] = ['Country', 'Area', 'Region'];
const DAYS: DayOfWeek[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface ScheduleFormState {
  hasSchedule: boolean;
  type: ScheduleType;
  yearlyMode: 'weekday' | 'date';
  month: number;
  week: number;
  day: DayOfWeek;
  dayOfMonth: number;
  monthStart: number;
  monthEnd: number;
  seasonalWeek: number | '';
  fixedDate: string;
}

// #1950: unlike TrailTagInfo (useTrails.ts), the backend's event-side TagInfoDto carries no tag
// id of its own (GetEventQuery.cs/GetEventsQuery.cs only return Name/NameEn/Slug/Color) — this
// local shape adds the `id` that handleSave's tagIds needs, resolved in buildForm by matching
// event.tags against useTags()'s own TagDto list.
interface SelectedEventTag {
  id: string;
  name: string;
  slug: string;
  color: string | null;
}

interface EventFormState {
  name: string;
  slug: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  type: EventType;
  activityType: ActivityType;
  status: EventStatus;
  organizerId: string;
  organizerName: string;
  organizerNameEn: string;
  organizerWebsite: string;
  alertMessage: string;
  alertMessageEn: string;
  alertSeverity: AlertSeverity | '';
  schedule: ScheduleFormState;
  socialLinks: SocialLink[];
  locationId: string;
  gpxPointLat: string;
  gpxPointLng: string;
  tags: SelectedEventTag[];
}

function buildScheduleForm(rule: ScheduleRule | null): ScheduleFormState {
  return {
    hasSchedule: rule != null,
    type: rule?.type ?? 'Yearly',
    yearlyMode: rule?.dayOfMonth != null ? 'date' : 'weekday',
    month: rule?.month ?? 7,
    week: rule?.weekOfMonth ?? 2,
    day: rule?.dayOfWeek ?? 'Saturday',
    dayOfMonth: rule?.dayOfMonth ?? 1,
    monthStart: rule?.monthStart ?? 10,
    monthEnd: rule?.monthEnd ?? 3,
    seasonalWeek: rule?.type === 'Seasonal' ? (rule.weekOfMonth ?? '') : '',
    fixedDate: rule?.date ?? '',
  };
}

function buildScheduleRule(s: ScheduleFormState): ScheduleRule | null {
  if (!s.hasSchedule) return null;
  if (s.type === 'Yearly') {
    return s.yearlyMode === 'date'
      ? { type: 'Yearly', month: s.month, dayOfMonth: s.dayOfMonth }
      : { type: 'Yearly', month: s.month, weekOfMonth: s.week, dayOfWeek: s.day };
  }
  if (s.type === 'Seasonal') {
    return {
      type: 'Seasonal',
      monthStart: s.monthStart,
      monthEnd: s.monthEnd,
      weekOfMonth: s.seasonalWeek === '' ? undefined : s.seasonalWeek,
      dayOfWeek: s.day,
    };
  }
  if (s.type === 'Fixed') {
    if (!s.fixedDate) return null;
    return { type: 'Fixed', date: s.fixedDate };
  }
  if (s.type === 'Approximate') {
    return {
      type: 'Approximate',
      month: s.month,
      ...(s.monthEnd > 0 && { monthEnd: s.monthEnd }),
    };
  }
  return null;
}

// #1950: event.tags (backend's TagInfoDto) has no id of its own — resolve each one against
// allTags by slug to recover the Guid id handleSave's tagIds needs. A tag not found in allTags
// (should not happen; every TagInfoDto on an event comes from a real Tag row) is dropped rather
// than carried forward with no usable id. Shared by buildForm (the full-reset path) and the
// one-shot backfill effect below (the allTags-still-loading path).
function resolveSelectedTags(tags: EventTagInfo[] | null | undefined, allTags: TagDto[]): SelectedEventTag[] {
  return (tags ?? [])
    .map(t => allTags.find(at => at.slug === t.slug))
    .filter((t): t is TagDto => t != null)
    .map(t => ({ id: t.id, name: t.name, slug: t.slug, color: t.color }));
}

function buildForm(event: EventDetailDto, allTags: TagDto[]): EventFormState {
  return {
    name: event.name,
    slug: event.slug,
    nameEn: event.nameEn ?? '',
    description: event.description ?? '',
    descriptionEn: event.descriptionEn ?? '',
    type: event.type,
    activityType: event.activityType,
    status: event.status,
    organizerId: event.organizerId ?? '',
    organizerName: event.organizerName ?? '',
    organizerNameEn: event.organizerNameEn ?? '',
    organizerWebsite: event.organizerWebsite ?? '',
    alertMessage: event.alertMessage ?? '',
    alertMessageEn: event.alertMessageEn ?? '',
    alertSeverity: event.alertSeverity ?? '',
    schedule: buildScheduleForm(event.scheduleRule ?? null),
    socialLinks: event.socialLinks?.map(l => ({ ...l })) ?? [],
    locationId: event.locationId ?? '',
    gpxPointLat: event.gpxPointLat != null ? String(event.gpxPointLat) : '',
    gpxPointLng: event.gpxPointLng != null ? String(event.gpxPointLng) : '',
    tags: resolveSelectedTags(event.tags, allTags),
  };
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <Typography
      variant="caption" fontWeight={600} letterSpacing={0.6}
      textTransform="uppercase" color="text.secondary"
      sx={{ display: 'block', mb: 1, mt: 0.5 }}
    >
      {children}
    </Typography>
  );
}

interface EventFormCardProps {
  event: EventDetailDto;
  linkedTrails?: Trail[];
  onClose: () => void;
  onSaved: (updated: EventDetailDto) => void;
  onNotify: (message: ReactNode, severity?: 'success' | 'error') => void;
  onUpdateEvent: (id: string, input: Omit<UpdateEventInput, 'id'>) => Promise<void>;
}

function TrailStartPicker({ trails, onPick }: { trails: Trail[]; onPick: (lat: number, lng: number) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (trails.length === 0) return null;
  return (
    <>
      <Tooltip title="Copy start point from a trail linked to this event">
        <IconButton size="small" onClick={e => setAnchor(e.currentTarget)}>
          <MyLocationIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {trails.map(trail => (
          <MenuItem key={trail.id} onClick={() => { onPick(trail.startLatitude!, trail.startLongitude!); setAnchor(null); }}>
            {trail.name}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}


function EventFormCardInner({ event, linkedTrails = [], onClose, onSaved, onNotify, onUpdateEvent }: EventFormCardProps) {
  const theme = useTheme();
  const eventStatusHelperId = useId();
  const { tags: allTags } = useTags();
  const [form, setForm] = useState<EventFormState>(() => buildForm(event, allTags));
  const [saving, setSaving] = useState(false);
  const [slugUnlocked, setSlugUnlocked] = useState(false);
  const { translate, translating } = useTranslate(msg => onNotify(msg, 'error'));
  const { locations } = useLocations();
  const sortedLocations = useMemo(() => [...locations].sort((a, b) => a.name.localeCompare(b.name)), [locations]);
  const selectedLocation = useMemo(() => sortedLocations.find(l => l.id === form.locationId), [sortedLocations, form.locationId]);
  // #1414: Country/Area/Region are "broad" Location types — climate for an event stuck with one
  // of these (and no precise GPX pin) falls back to GetEventClimateQuery.cs's Location.Center,
  // which is an estimate, not this event's exact spot.
  const isBroadLocationWithoutPin = !!selectedLocation
    && BROAD_LOCATION_TYPES.includes(selectedLocation.type)
    && !form.gpxPointLat && !form.gpxPointLng;
  const { organizers } = useOrganizers();
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [showSocialCard, setShowSocialCard] = useState(false);

  // allTags deliberately excluded — see the backfill effect right below for why folding it into
  // this dependency array hangs the component rather than just reading stale data.
  useEffect(() => { setForm(buildForm(event, allTags)); }, [event]); // eslint-disable-line react-hooks/exhaustive-deps

  // #1950: on first mount useTags() is typically still loading, so the reset above resolves
  // event.tags against an empty allTags and selects nothing — this backfills the match once
  // allTags actually has something in it. Deliberately NOT folded into the effect above as an
  // extra `allTags` dependency: useTags()'s `data: tags = []` default means allTags is a brand
  // new [] reference on every render while still loading, and an effect that unconditionally
  // calls setState in response to that on every one of those renders never lets the fetch's own
  // promise settle (each render's commit schedules another before the microtask queue gets a
  // turn) — an infinite loop that hangs the component rather than erroring, reproduced while
  // writing this issue's own tests. The ref below instead applies the backfill exactly once, the
  // first time allTags is non-empty, and never again — so it can't re-fire on a later unrelated
  // refetch and clobber an in-progress tag edit either.
  const tagsBackfilledRef = useRef(false);
  useEffect(() => {
    if (tagsBackfilledRef.current || allTags.length === 0) return;
    tagsBackfilledRef.current = true;
    setForm(prev => ({ ...prev, tags: resolveSelectedTags(event.tags, allTags) }));
  }, [allTags, event.tags]);

  const set = <K extends keyof EventFormState>(k: K, v: EventFormState[K]) =>
    setForm(prev => ({ ...prev, [k]: v }));

  const setSched = <K extends keyof ScheduleFormState>(k: K, v: ScheduleFormState[K]) =>
    setForm(prev => ({ ...prev, schedule: { ...prev.schedule, [k]: v } }));

  const handleTranslate = async () => {
    // #1548: name/nameEn is a proper noun, not prose — DeepL mistranslates event names.
    // Pass it through verbatim instead of routing it through the translate API.
    const fields = [
      { key: 'descriptionEn' as const,   src: form.description },
      { key: 'organizerNameEn' as const, src: form.organizerName },
      { key: 'alertMessageEn' as const,  src: form.alertMessage },
    ].filter(f => f.src?.trim());
    if (!fields.length && !form.name.trim()) return;
    const translated = fields.length ? await translate(fields.map(f => f.src)) : null;
    if (fields.length && !translated) return;
    setForm(prev => {
      const next = { ...prev };
      fields.forEach((f, i) => { (next as unknown as Record<string, string>)[f.key] = translated![i] ?? ''; });
      if (form.name.trim()) next.nameEn = form.name;
      return next;
    });
  };

  const handleSave = async () => {
    if (!form.name.trim()) { onNotify('Event name is required', 'error'); return; }
    setSaving(true);
    try {
      const socialLinks = form.socialLinks.filter(l => l.type.trim() && l.url.trim());
      const input: Omit<UpdateEventInput, 'id'> = {
        name: form.name.trim(),
        slug: form.slug.trim() || undefined,
        nameEn: trimToUndefined(form.nameEn),
        description: trimToUndefined(form.description),
        descriptionEn: trimToUndefined(form.descriptionEn),
        type: form.type,
        activityType: form.activityType,
        status: form.status,
        organizerName: trimToUndefined(form.organizerName),
        organizerNameEn: trimToUndefined(form.organizerNameEn),
        organizerWebsite: trimToUndefined(form.organizerWebsite),
        alertMessage: trimToUndefined(form.alertMessage),
        alertMessageEn: trimToUndefined(form.alertMessageEn),
        alertSeverity: form.alertSeverity || undefined,
        organizerId: form.organizerId || null,
        locationId: form.locationId || null,
        scheduleRule: buildScheduleRule(form.schedule),
        socialLinks: socialLinks.length > 0 ? socialLinks : null,
        gpxPointLat: form.gpxPointLat.trim() ? parseFloat(form.gpxPointLat) : null,
        gpxPointLng: form.gpxPointLng.trim() ? parseFloat(form.gpxPointLng) : null,
        // #1950: always the full current set, never a partial patch — UpdateEventCommand.cs:95
        // treats a null/omitted tagIds as "no change", so omitting it here on an intentional
        // clear-to-empty would silently leave the old tags in place instead.
        tagIds: form.tags.map(t => t.id),
      };
      await onUpdateEvent(event.id, input);
      onNotify('Event saved', 'success');
      onSaved({ ...event, ...input, id: event.id, slug: form.slug.trim() || event.slug });
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save event', 'error');
    } finally {
      setSaving(false);
    }
  };

  usePageShortcuts([
    { key: 's', handler: () => { if (!saving) void handleSave(); } },
    { key: 's', ctrl: true, allowInInput: true, handler: () => { if (!saving) void handleSave(); } },
    { key: 'Escape', allowInInput: true, handler: () => { if (!saving) onClose(); } },
  ]);

  const canTranslate = !!(form.name.trim() || form.description.trim() || form.organizerName.trim() || form.alertMessage.trim());
  const s = form.schedule;

  return (
    <Box sx={{ border: '2px solid', borderColor: 'primary.main', borderRadius: 2, p: 2.5, bgcolor: 'background.paper', mt: 1.5, mb: 2 }}>

      {/* Header */}
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1.5 }}>
        <Typography variant="subtitle1" fontWeight={600}>Edit event</Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <BilingualLangToggle />
          <Typography variant="caption" color="text.secondary">{event.slug}</Typography>
        </Stack>
      </Stack>
      <Stack direction="row" justifyContent="flex-end" spacing={1} sx={{ mb: 2 }}>
        <Button size="small" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button
          size="small" variant="contained"
          onClick={() => void handleSave()}
          disabled={saving || !form.name.trim()}
          startIcon={saving ? <CircularProgress size={14} /> : undefined}
        >
          {saving ? 'Saving…' : 'Save event'}
        </Button>
      </Stack>

      {/* Row 1: two-column */}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3 }}>

        {/* ── Left: Identity ── */}
        <Box>
          <SectionLabel>Identity</SectionLabel>
          <BilingualTextField
            size="small" fullWidth label="Name" sx={{ mb: 1.5 }}
            valueIs={form.name} valueEn={form.nameEn}
            onChangeIs={v => set('name', v)} onChangeEn={v => set('nameEn', v)}
            required error={!form.name.trim()}
          />
          <TextField
            size="small" fullWidth label="Slug" value={form.slug}
            onChange={e => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            sx={{ mb: 1.5 }}
            disabled={!slugUnlocked}
            helperText={slugUnlocked ? 'Changing the slug breaks existing bookmarks and shared links.' : 'Lowercase letters, numbers and hyphens only'}
            InputProps={{
              endAdornment: (
                <Tooltip title={slugUnlocked ? 'Lock slug' : 'Changing the slug will break any existing bookmarks or shared links to this event. Click to unlock.'}>
                  <IconButton size="small" onClick={() => setSlugUnlocked(v => !v)} color={slugUnlocked ? 'warning' : 'default'}>
                    {slugUnlocked ? <LockOpenIcon fontSize="small" /> : <LockIcon fontSize="small" />}
                  </IconButton>
                </Tooltip>
              ),
            }}
          />
          <BilingualTextField
            size="small" fullWidth label="Event description" multiline rows={18} sx={{ mb: 1.5 }}
            valueIs={form.description} valueEn={form.descriptionEn}
            onChangeIs={v => set('description', v)} onChangeEn={v => set('descriptionEn', v)}
          />
        </Box>

        {/* ── Right: Classification + Organizer ── */}
        <Box>
          <SectionLabel>Classification</SectionLabel>
          <Stack direction="row" spacing={1.5} sx={{ mb: 1.5 }}>
            <FormControl size="small" fullWidth>
              <InputLabel>Type</InputLabel>
              <Select value={form.type} label="Type" onChange={e => set('type', e.target.value as EventType)}>
                {EVENT_TYPES.map(t => <MenuItem key={t} value={t}>{t}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControl size="small" fullWidth>
              <InputLabel>Status</InputLabel>
              <Select value={form.status} label="Status" onChange={e => set('status', e.target.value as EventStatus)}
                aria-describedby={event.status === 'Cancelled' && form.status !== 'Cancelled' ? eventStatusHelperId : undefined}>
                {EVENT_STATUSES.map(st => <MenuItem key={st} value={st}>{EVENT_STATUS_LABELS[st]}</MenuItem>)}
              </Select>
              {event.status === 'Cancelled' && form.status !== 'Cancelled' && (
                <FormHelperText id={eventStatusHelperId}>Reactivating won't restore cancelled editions or races.</FormHelperText>
              )}
            </FormControl>
          </Stack>
          <FormControl size="small" fullWidth sx={{ mb: 1.5 }}>
            <InputLabel>Activity</InputLabel>
            <Select value={form.activityType} label="Activity" onChange={e => set('activityType', e.target.value as ActivityType)}>
              {ACTIVITY_TYPES.map(t => <MenuItem key={t} value={t}>{t}</MenuItem>)}
            </Select>
          </FormControl>

          <Divider sx={{ my: 1.5 }} />

          <SectionLabel>Organizer</SectionLabel>
          <Autocomplete
            size="small"
            options={organizers}
            value={organizers.find(o => o.id === form.organizerId) ?? null}
            onChange={(_, value) => {
              set('organizerId', value?.id ?? '');
              set('organizerName', value?.name ?? '');
              set('organizerWebsite', value?.website ?? '');
            }}
            getOptionLabel={o => o.name}
            isOptionEqualToValue={(o, v) => o.id === v.id}
            renderInput={params => <TextField {...params} label="Organizer" placeholder="Search organizers…" />}
            sx={{ mb: 1.5 }}
          />
          <TextField
            size="small" fullWidth label="Organizer website (override)" value={form.organizerWebsite}
            onChange={e => set('organizerWebsite', e.target.value)}
            placeholder="https://…"
            helperText="Leave blank to use the organizer's website"
          />
          <Divider sx={{ my: 1.5 }} />
          <SectionLabel>Location</SectionLabel>
          <Autocomplete
            size="small"
            options={sortedLocations}
            value={selectedLocation ?? null}
            onChange={(_, value) => set('locationId', value?.id ?? '')}
            getOptionLabel={o => o.name}
            isOptionEqualToValue={(o, v) => o.id === v.id}
            renderInput={params => <TextField {...params} label="Location" sx={{ mb: 1.5 }} />}
          />
          {/* #1414: a Country/Area/Region-type Location with no precise GPX pin means
              GetEventClimateQuery.cs will fall back to that broad Location's center for climate
              data — flag it here so admins know to add a pin for accuracy. */}
          {isBroadLocationWithoutPin && (
            <Alert severity="info" sx={{ mb: 1.5 }}>
              Climate data will be approximate for this broad area — add a precise point for accuracy.
            </Alert>
          )}

          <Stack direction="row" alignItems="center" spacing={0.5} sx={{ mb: 1 }}>
            <Typography variant="caption" fontWeight={600} letterSpacing={0.6} textTransform="uppercase" color="text.secondary">
              GPX Pin
            </Typography>
            <Tooltip title="Pick on map">
              <IconButton size="small" onClick={() => setShowMapPicker(true)}>
                <MapIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <TrailStartPicker
              trails={linkedTrails}
              onPick={(lat, lng) => {
                set('gpxPointLat', String(parseFloat(lat.toFixed(6))));
                set('gpxPointLng', String(parseFloat(lng.toFixed(6))));
              }}
            />
            {(form.gpxPointLat || form.gpxPointLng) && (
              <Tooltip title="Clear pin">
                <IconButton size="small" onClick={() => { set('gpxPointLat', ''); set('gpxPointLng', ''); }}>
                  <ClearIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
            <TextField
              size="small" label="Latitude" value={form.gpxPointLat}
              onChange={e => set('gpxPointLat', e.target.value)}
              onPaste={e => {
                const parsed = parseCoordPaste(e.clipboardData.getData('text'));
                if (parsed) {
                  e.preventDefault();
                  set('gpxPointLat', String(parseFloat(parsed.lat.toFixed(6))));
                  set('gpxPointLng', String(parseFloat(parsed.lng.toFixed(6))));
                }
              }}
              placeholder="64.1355"
              inputProps={{ inputMode: 'decimal' }}
            />
            <TextField
              size="small" label="Longitude" value={form.gpxPointLng}
              onChange={e => set('gpxPointLng', e.target.value)}
              placeholder="-21.8954"
              inputProps={{ inputMode: 'decimal' }}
            />
          </Box>
        </Box>
      </Box>

      {/* Row 2: Schedule + Social links side by side */}
      <Divider sx={{ my: 2 }} />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3 }}>

        {/* ── Schedule rule ── */}
        <Box>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <SectionLabel>Schedule rule</SectionLabel>
            <FormControlLabel
              control={<Switch size="small" checked={s.hasSchedule} onChange={e => setSched('hasSchedule', e.target.checked)} />}
              label={<Typography variant="caption">{s.hasSchedule ? 'On' : 'Off'}</Typography>}
              sx={{ m: 0 }}
            />
          </Stack>

          {s.hasSchedule && (
            <Stack spacing={1.5}>
              {/* Type selector */}
              <Stack direction="row" spacing={1} flexWrap="wrap">
                {(['Yearly', 'Seasonal', 'Fixed', 'Approximate'] as ScheduleType[]).map(t => (
                  <Button key={t} size="small"
                    variant={s.type === t ? 'contained' : 'outlined'}
                    onClick={() => setSched('type', t)}
                  >{t}</Button>
                ))}
              </Stack>

              {s.type === 'Yearly' && (
                <Stack spacing={1}>
                  <Stack direction="row" spacing={1}>
                    <Button size="small" variant={s.yearlyMode === 'weekday' ? 'contained' : 'outlined'} onClick={() => setSched('yearlyMode', 'weekday')}>Weekday</Button>
                    <Button size="small" variant={s.yearlyMode === 'date' ? 'contained' : 'outlined'} onClick={() => setSched('yearlyMode', 'date')}>Date</Button>
                  </Stack>
                  {s.yearlyMode === 'weekday' ? (
                    <Box sx={{ display: 'grid', gridTemplateColumns: '80px 1fr 1fr', gap: 1 }}>
                      <FormControl size="small">
                        <InputLabel>Week</InputLabel>
                        <Select value={s.week} label="Week" onChange={e => setSched('week', Number(e.target.value))}>
                          {[1,2,3,4,-1].map(w => <MenuItem key={w} value={w}>{w === -1 ? 'Last' : `${w}.`}</MenuItem>)}
                        </Select>
                      </FormControl>
                      <FormControl size="small">
                        <InputLabel>Day</InputLabel>
                        <Select value={s.day} label="Day" onChange={e => setSched('day', e.target.value as DayOfWeek)}>
                          {DAYS.map(d => <MenuItem key={d} value={d}>{d}</MenuItem>)}
                        </Select>
                      </FormControl>
                      <FormControl size="small">
                        <InputLabel>Month</InputLabel>
                        <Select value={s.month} label="Month" onChange={e => setSched('month', Number(e.target.value))}>
                          {MONTHS.slice(1).map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
                        </Select>
                      </FormControl>
                    </Box>
                  ) : (
                    <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 80px', gap: 1 }}>
                      <FormControl size="small">
                        <InputLabel>Month</InputLabel>
                        <Select value={s.month} label="Month" onChange={e => setSched('month', Number(e.target.value))}>
                          {MONTHS.slice(1).map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
                        </Select>
                      </FormControl>
                      <FormControl size="small">
                        <InputLabel>Day</InputLabel>
                        <Select value={s.dayOfMonth} label="Day" onChange={e => setSched('dayOfMonth', Number(e.target.value))}>
                          {Array.from({ length: 31 }, (_, i) => i + 1).map(d => <MenuItem key={d} value={d}>{d}</MenuItem>)}
                        </Select>
                      </FormControl>
                    </Box>
                  )}
                </Stack>
              )}

              {s.type === 'Seasonal' && (
                <Box sx={{ display: 'grid', gridTemplateColumns: '90px 1fr 80px 80px', gap: 1 }}>
                  <FormControl size="small">
                    <InputLabel>Week</InputLabel>
                    <Select value={s.seasonalWeek} label="Week" onChange={e => setSched('seasonalWeek', e.target.value === '' ? '' : Number(e.target.value))}>
                      <MenuItem value="">Every</MenuItem>
                      {[1,2,3,4,-1].map(w => <MenuItem key={w} value={w}>{w === -1 ? 'Last' : `${w}.`}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small">
                    <InputLabel>Day</InputLabel>
                    <Select value={s.day} label="Day" onChange={e => setSched('day', e.target.value as DayOfWeek)}>
                      {DAYS.map(d => <MenuItem key={d} value={d}>{d}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small">
                    <InputLabel>From</InputLabel>
                    <Select value={s.monthStart} label="From" onChange={e => setSched('monthStart', Number(e.target.value))}>
                      {MONTHS_SHORT.slice(1).map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small">
                    <InputLabel>To</InputLabel>
                    <Select value={s.monthEnd} label="To" onChange={e => setSched('monthEnd', Number(e.target.value))}>
                      {MONTHS_SHORT.slice(1).map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
                    </Select>
                  </FormControl>
                </Box>
              )}

              {s.type === 'Fixed' && (
                <DatePicker
                  label="Date"
                  value={s.fixedDate ? dayjs(s.fixedDate) : null}
                  onChange={v => setSched('fixedDate', v ? v.format('YYYY-MM-DD') : '')}
                  slotProps={{ textField: { size: 'small', fullWidth: true } }}
                />
              )}

              {s.type === 'Approximate' && (
                <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
                  <FormControl size="small">
                    <InputLabel>Month</InputLabel>
                    <Select value={s.month} label="Month" onChange={e => setSched('month', Number(e.target.value))}>
                      {MONTHS.slice(1).map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <FormControl size="small">
                    <InputLabel>Until (optional)</InputLabel>
                    <Select value={s.monthEnd} label="Until (optional)" onChange={e => setSched('monthEnd', Number(e.target.value))}>
                      <MenuItem value={0}>—</MenuItem>
                      {MONTHS.slice(1).map((m, i) => <MenuItem key={m} value={i + 1}>{m}</MenuItem>)}
                    </Select>
                  </FormControl>
                </Box>
              )}
            </Stack>
          )}
        </Box>

        {/* ── Social links ── */}
        <Box>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <SectionLabel>Social links</SectionLabel>
            <Tooltip title="Add social link">
              <IconButton size="small" onClick={() => set('socialLinks', [...form.socialLinks, { type: '', url: '' }])}>
                <AddIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
          {form.socialLinks.length === 0 ? (
            <Typography variant="body2" color="text.secondary">No social links.</Typography>
          ) : (
            <Stack spacing={1}>
              {form.socialLinks.map((link, i) => (
                <Stack key={i} direction="row" spacing={1} alignItems="center">
                  <TextField
                    size="small" label="Type" value={link.type}
                    onChange={e => set('socialLinks', form.socialLinks.map((l, j) => j === i ? { ...l, type: e.target.value } : l))}
                    placeholder="Instagram"
                    sx={{ width: 130, flexShrink: 0 }}
                  />
                  <TextField
                    size="small" fullWidth label="URL" value={link.url}
                    onChange={e => set('socialLinks', form.socialLinks.map((l, j) => j === i ? { ...l, url: e.target.value } : l))}
                    placeholder="https://…"
                  />
                  <IconButton size="small" color="error"
                    onClick={() => set('socialLinks', form.socialLinks.filter((_, j) => j !== i))}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </Stack>
              ))}
            </Stack>
          )}
        </Box>
      </Box>

      {/* Tags — full width, same Autocomplete component/behavior as TrailFormCard.tsx's own Tags
          section (multi-select, disableCloseOnSelect, colour-dot renderOption, coloured Chip
          renderTags). #1950 */}
      <Divider sx={{ my: 2 }} />
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <SectionLabel><TagIcon sx={{ fontSize: 18, mr: 0.5, verticalAlign: 'text-bottom' }} />Tags</SectionLabel>
        {/* #1991: single-event sibling to SocialMediaPage.tsx's month-roundup card — opens a
            dialog that draws this event's own name/date/location/tags as a 1080x1080 PNG. */}
        <Button size="small" variant="outlined" startIcon={<ShareIcon fontSize="small" />} onClick={() => setShowSocialCard(true)} sx={{ minHeight: 44 }}>
          Generate social card
        </Button>
      </Stack>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Autocomplete
          multiple size="small" disableCloseOnSelect
          options={allTags}
          getOptionLabel={opt => opt.name}
          value={allTags.filter(t => form.tags.some(ft => ft.id === t.id))}
          onChange={(_e, selected) => set('tags', selected.map(t => ({ id: t.id, name: t.name, slug: t.slug, color: t.color })))}
          isOptionEqualToValue={(opt, val) => opt.id === val.id}
          renderOption={(props, option, { selected }) => (
            <li {...props} key={option.id}>
              <Checkbox icon={<CheckBoxOutlineBlank fontSize="small" />} checkedIcon={<CheckBoxIcon fontSize="small" />} checked={selected} sx={{ mr: 1 }} />
              {option.color && <Box component="span" sx={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', backgroundColor: option.color, mr: 1 }} />}
              {option.name}
            </li>
          )}
          renderTags={(value, getTagProps) => value.map((tag, index) => {
            const { key, ...rest } = getTagProps({ index });
            return (
              <Chip key={key} label={tag.name} {...rest}
                sx={{ backgroundColor: tag.color || undefined,
                  color: tag.color ? theme.palette.getContrastText(tag.color) : undefined,
                  '& .MuiChip-deleteIcon': { color: tag.color ? alpha(theme.palette.getContrastText(tag.color), 0.7) : undefined } }}
                variant={tag.color ? 'filled' : 'outlined'} />
            );
          })}
          renderInput={params => <TextField {...params} label="Tags" placeholder="Search tags…" />}
        />
      </Paper>

      {/* Row 3: Alert banner — full width */}
      <Divider sx={{ my: 2 }} />
      <SectionLabel>Alert banner</SectionLabel>
      <Stack direction="row" spacing={1.5} alignItems="flex-start">
        <BilingualTextField
          size="small" fullWidth label="Alert message" multiline rows={2}
          valueIs={form.alertMessage} valueEn={form.alertMessageEn}
          onChangeIs={v => set('alertMessage', v)} onChangeEn={v => set('alertMessageEn', v)}
        />
        <FormControl size="small" sx={{ minWidth: 120, flexShrink: 0 }}>
          <InputLabel>Severity</InputLabel>
          <Select value={form.alertSeverity} label="Severity"
            onChange={e => set('alertSeverity', e.target.value as AlertSeverity | '')}>
            <MenuItem value=""><em>None</em></MenuItem>
            {ALERT_SEVERITIES.map(sv => <MenuItem key={sv} value={sv}>{sv}</MenuItem>)}
          </Select>
        </FormControl>
      </Stack>
      {form.alertMessage.trim() && form.alertSeverity && (
        <Alert severity={form.alertSeverity} sx={{ mt: 1.5 }}>
          {form.alertMessage}
        </Alert>
      )}

      <EventSocialCardDialog
        open={showSocialCard}
        event={event}
        onClose={() => setShowSocialCard(false)}
      />

      <GpxMapPicker
        open={showMapPicker}
        initialLat={form.gpxPointLat ? parseFloat(form.gpxPointLat) : null}
        initialLng={form.gpxPointLng ? parseFloat(form.gpxPointLng) : null}
        onConfirm={(lat, lng) => {
          set('gpxPointLat', String(parseFloat(lat.toFixed(6))));
          set('gpxPointLng', String(parseFloat(lng.toFixed(6))));
        }}
        onClose={() => setShowMapPicker(false)}
      />

      {/* Footer */}
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 2 }}>
        <Button
          size="small"
          startIcon={translating ? <CircularProgress size={14} /> : <TranslateIcon />}
          disabled={translating || !canTranslate}
          onClick={() => void handleTranslate()}
        >
          Translate to EN
        </Button>
        <Stack direction="row" spacing={1}>
          <Button size="small" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button
            size="small" variant="contained"
            onClick={() => void handleSave()}
            disabled={saving || !form.name.trim()}
            startIcon={saving ? <CircularProgress size={14} /> : undefined}
          >
            {saving ? 'Saving…' : 'Save event'}
          </Button>
        </Stack>
      </Stack>
    </Box>
  );
}

export default function EventFormCard(props: EventFormCardProps) {
  return (
    <BilingualLangProvider>
      <EventFormCardInner {...props} />
    </BilingualLangProvider>
  );
}
