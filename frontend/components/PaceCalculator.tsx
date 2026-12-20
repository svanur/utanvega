import { useState, useCallback, useMemo, useEffect } from 'react';
import { Box, TextField, Typography, Paper, ToggleButtonGroup, ToggleButton, Chip, Divider, IconButton, InputAdornment, Table, TableBody, TableRow, TableCell, Collapse, Autocomplete } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import KeyboardArrowUp from '@mui/icons-material/KeyboardArrowUp';
import KeyboardArrowDown from '@mui/icons-material/KeyboardArrowDown';
import Terrain from '@mui/icons-material/Terrain';
import ExpandMore from '@mui/icons-material/ExpandMore';
import RestartAlt from '@mui/icons-material/RestartAlt';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { API_URL } from '../hooks/useTrails';
import { estimateDurationMinutes } from '../utils/estimateDuration';
import TimeSlider from './TimeSlider';

type Field = 'pace' | 'distance' | 'time';
type Touched = Record<Field, boolean>;

const ALL_FIELDS: Field[] = ['pace', 'distance', 'time'];

// Stickiness order used only as a tie-breaker in promoteDriver() below -
// pace and distance are the fields runners most commonly treat as "givens",
// time is the one most commonly solved for.
const DRIVER_PRIORITY: Record<Field, number> = { pace: 0, distance: 1, time: 2 };

const DEFAULT_DRIVERS: [Field, Field] = ['pace', 'distance'];
const DEFAULT_TOUCHED: Touched = { pace: false, distance: false, time: false };

/** The one field *not* in the driver pair - the one compute() will overwrite. */
function derivedFieldOf(drivers: [Field, Field]): Field {
    return ALL_FIELDS.find(f => !drivers.includes(f))!;
}

/**
 * Decide the new driver pair when `field` is edited directly (text field,
 * slider, or stepper). If `field` is already a driver, nothing changes - the
 * same field keeps getting recomputed. Otherwise `field` is the current
 * *derived* field being promoted into the pair, so one of the two existing
 * drivers has to be evicted (and becomes the new derived field):
 * - a driver the user has never actually typed a value into (still just the
 *   initial default placeholder) is evicted first, since it was never really
 *   "driving" anything;
 * - if both current drivers hold real, user-entered values, fall back to the
 *   fixed stickiness order above (pace > distance > time);
 * - #2114: if *neither* current driver holds a real, user-entered value (both
 *   untouched - e.g. one was just blanked by the user, the other has never
 *   been more than a frozen, auto-derived display per #2110), DRIVER_PRIORITY
 *   alone must not decide, or the stickiest field (pace) wins by construction
 *   regardless of which one is actually stale. Evict whichever of the two is
 *   currently non-blank instead - that's the leftover/frozen one - and keep
 *   the one the user just blanked, so compute() blanks the derived field from
 *   it rather than silently deriving a real-looking value off the stale one.
 * - #2137: that blankness check stops distinguishing them the moment #2135's
 *   self-heal gives the just-blanked field a real-looking recomputed value too
 *   (clear -> self-heal -> clear the other -> self-heal leaves both "touched:
 *   false, non-blank"). `touched` alone can no longer tell "genuinely still
 *   driving, just currently stale from a clear" apart from "has never once
 *   been a real, user-typed value - pure derived display". `everTouched` is
 *   that missing signal: a one-way latch, true forever once the user has
 *   directly typed a non-blank value into the field, never reset by clearing
 *   it. When both drivers are evenly untouched *and* evenly non-blank, evict
 *   whichever of the two was never genuinely typed - keep the one that once
 *   was, even if it's currently sitting on a self-healed value. Only fall
 *   back to DRIVER_PRIORITY if `everTouched` doesn't distinguish them either
 *   (neither was ever typed, e.g. two self-healed fields on first load).
 */
function promoteDriver(field: Field, drivers: [Field, Field], touched: Touched, everTouched: Touched, values: Record<Field, string>): [Field, Field] {
    if (drivers.includes(field)) return drivers;
    const [a, b] = drivers;
    const isBlank = (f: Field) => values[f].trim() === '';
    const evict = touched[a] !== touched[b]
        ? (touched[a] ? b : a)
        : touched[a]
            ? (DRIVER_PRIORITY[a] <= DRIVER_PRIORITY[b] ? b : a)
            : (isBlank(a) !== isBlank(b)
                ? (isBlank(a) ? b : a)
                : (everTouched[a] !== everTouched[b]
                    ? (everTouched[a] ? b : a)
                    : (DRIVER_PRIORITY[a] <= DRIVER_PRIORITY[b] ? b : a)));
    return [evict === a ? b : a, field];
}

// Parse "mm:ss" or "h:mm:ss" or plain minutes to total minutes
function parseTime(val: string): number | null {
    const trimmed = val.trim();
    if (!trimmed) return null;

    const parts = trimmed.split(':').map(Number);
    if (parts.some(isNaN)) return null;

    if (parts.length === 3) return parts[0] * 60 + parts[1] + parts[2] / 60;
    if (parts.length === 2) return parts[0] + parts[1] / 60;
    if (parts.length === 1) return parts[0];
    return null;
}

// Format minutes to "h:mm:ss" or "m:ss"
function formatTime(minutes: number): string {
    if (minutes < 0) return '—';
    const totalSeconds = Math.round(minutes * 60);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

// Format pace as "m:ss /km" or "/mi"
function formatPace(minPerUnit: number): string {
    if (minPerUnit < 0) return '—';
    const totalSeconds = Math.round(minPerUnit * 60);
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

// Common race presets
const PRESETS = [
    { key: '5k', km: 5 },
    { key: '10k', km: 10 },
    { key: 'half', km: 21.0975 },
    { key: 'marathon', km: 42.195 },
    { key: '100k', km: 100 },
    { key: '100m', km: 160.934 },
];

const MI_TO_KM = 1.60934;
const FT_TO_M = 0.3048;

/** Accept both '.' and ',' as decimal separator (common on Icelandic/European keyboards). */
const parseDecimal = (s: string): number => parseFloat(s.replace(',', '.'));

// #2112: `parseDecimal(x) || null` treats a literal "0" distance the same as an unparseable/absent
// one, because 0 is falsy. Check NaN explicitly so a genuine 0 survives as a present value.
const parseDistance = (s: string): number | null => {
    const n = parseDecimal(s);
    return isNaN(n) ? null : n;
};

type TerrainType = 'road' | 'gravel' | 'trail' | 'technical';

const TERRAIN_FACTORS: Record<TerrainType, number> = {
    road: 1.0,
    gravel: 1.05,
    trail: 1.12,
    technical: 1.22,
};

const TERRAIN_EMOJIS: Record<TerrainType, string> = {
    road: '🛣️',
    gravel: '🪨',
    trail: '🌲',
    technical: '⛰️',
};

// Minutes added per 100m of elevation gain (trail running heuristic)
const CLIMB_FACTOR = 0.5; // ~30 sec per 100m gain

interface TrailOption {
    name: string;
    distance: number; // km
    elevationGain: number; // m
    activityType: string;
}

export default function PaceCalculator() {
    const { t } = useTranslation();
    const theme = useTheme();
    const [searchParams, setSearchParams] = useSearchParams();

    const [paceStr, setPaceStr] = useState(() => {
        const p = searchParams.get('pace'); return p ? p.replace(/-/g, ':') : '';
    });
    const [distanceStr, setDistanceStr] = useState(() => searchParams.get('dist') ?? '');
    const [timeStr, setTimeStr] = useState(() => {
        const p = searchParams.get('time'); return p ? p.replace(/-/g, ':') : '';
    });
    const [unit, setUnit] = useState<'km' | 'mi'>(() => (searchParams.get('unit') as 'km' | 'mi') ?? 'km');

    // Which two fields are currently treated as inputs ("drivers"); the third
    // is always the one compute() derives. See promoteDriver() for how a
    // direct edit moves a field into this pair.
    const [drivers, setDrivers] = useState<[Field, Field]>(DEFAULT_DRIVERS);
    const [touched, setTouched] = useState<Touched>(DEFAULT_TOUCHED);

    // #2137: unlike `touched` (which tracks the field's *current* blank/non-blank state and so
    // legitimately flips back to false when a driver is cleared), `everTouched` only ever latches
    // true - once the user has directly typed a non-blank value into a field, it stays true even
    // after that field is cleared and #2135's self-heal gives it a new, non-blank value again. It
    // exists purely as promoteDriver()'s fallback signal for telling "currently stale from a clear,
    // but once a real driver" apart from "never once a real, user-typed value" when `touched` ties.
    const [everTouched, setEverTouched] = useState<Touched>(DEFAULT_TOUCHED);

    // #2135: whichever field compute() currently overwrites - drives the "calculated" visual cue
    // on its TextField below, so it's always obvious which value is derived vs. user-entered.
    const derivedField = useMemo(() => derivedFieldOf(drivers), [drivers]);

    // #2135: cue styling for whichever TextField currently holds `derivedField` - a background
    // tint on the bordered input box plus a bold label, both via theme tokens only (no hardcoded
    // colors, so this stays correct in dark mode too). Non-derived fields get the theme's
    // regular-weight label back explicitly, so switching which field is derived doesn't leave a
    // stale bold label behind on the one that lost the role.
    const derivedCueSx = (field: Field) => ({
        sx: { '& .MuiOutlinedInput-root': field === derivedField ? { bgcolor: 'action.selected' } : {} },
        InputLabelProps: {
            sx: { fontWeight: field === derivedField ? theme.typography.fontWeightBold : theme.typography.fontWeightRegular },
        },
    });

    // Trail adjustments
    const [trailOpen, setTrailOpen] = useState(false);
    const [elevGainStr, setElevGainStr] = useState('');
    const [terrain, setTerrain] = useState<TerrainType>('trail');

    const [trailInputValue, setTrailInputValue] = useState('');
    const [trailOptions, setTrailOptions] = useState<TrailOption[]>([]);
    const [selectedTrail, setSelectedTrail] = useState<TrailOption | null>(null);

    useEffect(() => {
        fetch(`${API_URL}/api/v1/trails`)
            .then(r => r.json())
            .then((data: { name: string; length: number; elevationGain: number; activityType: string; status: string }[]) => {
                setTrailOptions(
                    data
                        .filter(t => t.status === 'Published')
                        .map(t => ({ name: t.name, distance: t.length / 1000, elevationGain: t.elevationGain, activityType: t.activityType }))
                        .sort((a, b) => a.name.localeCompare(b.name))
                );
            })
            .catch(() => { /* trail picker is optional */ });
    }, []);

    // Sync to URL
    useEffect(() => {
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (paceStr) next.set('pace', paceStr.replace(/:/g, '-')); else next.delete('pace');
            if (distanceStr) next.set('dist', distanceStr); else next.delete('dist');
            if (timeStr) next.set('time', timeStr.replace(/:/g, '-')); else next.delete('time');
            if (unit !== 'km') next.set('unit', unit); else next.delete('unit');
            return next;
        }, { replace: true });
    }, [paceStr, distanceStr, timeStr, unit]); // eslint-disable-line react-hooks/exhaustive-deps

    // Recomputes whichever field is `derived` from the other two - which
    // field that is comes from the driver pair, not from which values
    // happen to be non-null (see promoteDriver() for how the pair updates).
    const compute = useCallback((derived: Field, pVal: string, dVal: string, tVal: string) => {
        // #2109: blank-detection has to match the convention promote() already uses
        // (val.trim() === '') rather than "parseTime/parseDecimal returned null" - a driver can be
        // non-blank yet transiently unparseable while the user is still mid-keystroke (e.g. an
        // extra ':' typed into Pace), and that must NOT blank the other, untouched field below.
        const paceBlank = pVal.trim() === '';
        const distBlank = dVal.trim() === '';
        const timeBlank = tVal.trim() === '';

        const pace = parseTime(pVal);
        const dist = parseDistance(dVal);
        const time = parseTime(tVal);

        // #2107: when a required driver is genuinely empty, the derived field must be cleared
        // rather than left showing a stale value from before it was blanked - otherwise clearing
        // both drivers then retyping only one leaves the derived field frozen on its pre-clear
        // value. #2109: but if both drivers are non-blank and one is merely mid-edit and not yet
        // parseable, leave the derived field as-is instead of flashing it blank.
        if (derived === 'time') {
            if (paceBlank || distBlank) setTimeStr('');
            else if (pace !== null && dist !== null) setTimeStr(formatTime(pace * dist));
        } else if (derived === 'pace') {
            if (timeBlank || distBlank) setPaceStr('');
            // #2112 follow-up: dist === 0 is now a representable value (see parseDistance()), but
            // dividing by it produces Infinity/NaN rather than a sane pace - blank instead.
            else if (time !== null && dist !== null && dist !== 0) setPaceStr(formatPace(time / dist));
            else if (dist === 0) setPaceStr('');
        } else {
            if (paceBlank || timeBlank) setDistanceStr('');
            // Symmetric guard: pace === 0 is reachable via literal "0:00" (see parseTime()), and
            // time/pace would divide by zero the same way time/dist does above.
            else if (pace !== null && time !== null && pace !== 0) setDistanceStr((time / pace).toFixed(2));
            else if (pace === 0) setDistanceStr('');
        }
    }, []);

    // Promotes `field` into the driver pair (see promoteDriver()) based on its new value `val`,
    // and keeps `touched` in sync with whether that value is real or blank. Returns the
    // resulting pair so the caller can compute() the right derived field.
    //
    // #2106 review: touched[field] used to only ever get set to true, never back to false when
    // the field was cleared - so a blanked field kept outranking a real-valued one in
    // promoteDriver()'s tie-break, permanently blocking recompute. `touched` must track the
    // field's *current* blank/non-blank state, not just "was ever edited".
    const promote = (field: Field, val: string): [Field, Field] => {
        const isBlank = val.trim() === '';
        const nextTouched: Touched = touched[field] === !isBlank ? touched : { ...touched, [field]: !isBlank };
        // #2137: only ever latches true, on a genuine non-blank direct edit - never reset back to
        // false when `field` is cleared (that's `touched`'s job). See `everTouched`'s declaration.
        const nextEverTouched: Touched = isBlank || everTouched[field] ? everTouched : { ...everTouched, [field]: true };

        let nextDrivers = drivers;
        if (isBlank) {
            if (drivers.includes(field)) {
                // `field` was a real driver but just got cleared - it isn't actually driving
                // anything anymore, so hand its slot back to whatever was being derived before.
                const other = drivers[0] === field ? drivers[1] : drivers[0];
                nextDrivers = [other, derivedFieldOf(drivers)];
            }
            // else: `field` was already the derived slot - clearing it doesn't change who drives.
        } else {
            // #2114: the two *current* drivers are, by definition, never `field` itself, so
            // reading their live values off state (rather than `val`) here is safe - neither has
            // changed this render.
            nextDrivers = promoteDriver(field, drivers, nextTouched, nextEverTouched, { pace: paceStr, distance: distanceStr, time: timeStr });
        }

        if (nextTouched !== touched) setTouched(nextTouched);
        if (nextEverTouched !== everTouched) setEverTouched(nextEverTouched);
        if (nextDrivers !== drivers) setDrivers(nextDrivers);
        return nextDrivers;
    };

    const handlePaceChange = (val: string) => {
        setPaceStr(val);
        const nextDrivers = promote('pace', val);
        const derived = derivedFieldOf(nextDrivers);
        // #2135: clearing Pace promotes it straight into the derived slot (see promote()), so it
        // must recompute too - not just the two other fields - or it's left permanently blank
        // even though the other two still hold valid values. compute() itself already no-ops
        // correctly when one of the *other* two is blank/unparseable, so calling it unconditionally
        // here is safe - it only ever (re)writes `derived`, never the field the user is editing
        // unless that's exactly the field that got promoted into `derived` above.
        compute(derived, val, distanceStr, timeStr);
    };

    const handleDistanceChange = (val: string) => {
        setDistanceStr(val);
        const nextDrivers = promote('distance', val);
        const derived = derivedFieldOf(nextDrivers);
        compute(derived, paceStr, val, timeStr);
    };

    const handleTimeChange = (val: string) => {
        setTimeStr(val);
        const nextDrivers = promote('time', val);
        const derived = derivedFieldOf(nextDrivers);
        compute(derived, paceStr, distanceStr, val);
    };

    const handleUnitToggle = (_: React.MouseEvent<HTMLElement>, newUnit: 'km' | 'mi' | null) => {
        if (!newUnit) return;
        const pace = parseTime(paceStr);
        const dist = parseDistance(distanceStr);

        if (newUnit === 'mi' && unit === 'km') {
            // #2116: `if (dist)` treated a literal 0 distance the same as absent, skipping the
            // conversion - dist === 0 is a real value here (see parseDistance()) and must convert too.
            if (dist !== null) setDistanceStr((dist / MI_TO_KM).toFixed(2));
            if (pace) setPaceStr(formatPace(pace * MI_TO_KM));
        } else if (newUnit === 'km' && unit === 'mi') {
            if (dist !== null) setDistanceStr((dist * MI_TO_KM).toFixed(2));
            if (pace) setPaceStr(formatPace(pace / MI_TO_KM));
        }
        setUnit(newUnit);
    };

    const handlePreset = (km: number) => {
        const d = unit === 'mi' ? km / MI_TO_KM : km;
        const dStr = d % 1 === 0 ? d.toString() : d.toFixed(2);
        setDistanceStr(dStr);
        const nextDrivers = promote('distance', dStr);
        const derived = derivedFieldOf(nextDrivers);
        if (derived !== 'distance') compute(derived, paceStr, dStr, timeStr);
    };

    const applyExample = (pace: string, distance: string, time: string) => {
        setPaceStr(pace);
        setDistanceStr(distance);
        setTimeStr(time);
        // Each example always leaves exactly one field blank - the two
        // filled fields are the given inputs, the blank one is derived.
        // Set the driver pair explicitly from that rather than promoting
        // one field at a time, since all three fields change together here.
        const nextDrivers: [Field, Field] = !pace ? ['distance', 'time']
            : !time ? ['pace', 'distance']
            : ['pace', 'time'];
        setDrivers(nextDrivers);
        const nextTouched: Touched = {
            pace: nextDrivers.includes('pace'),
            distance: nextDrivers.includes('distance'),
            time: nextDrivers.includes('time'),
        };
        setTouched(nextTouched);
        // #2137: an example's two filled fields are genuine given inputs, same as if the user had
        // typed them directly - everTouched must latch true for them too, or the very next
        // clear/self-heal/retype chain could misjudge them as "never really driven".
        setEverTouched(nextTouched);
        compute(derivedFieldOf(nextDrivers), pace, distance, time);
    };

    const handleTrailSelect = (_: unknown, trail: TrailOption | null) => {
        setSelectedTrail(trail);
        if (!trail) return;

        // Fill distance
        const d = unit === 'mi' ? trail.distance / MI_TO_KM : trail.distance;
        const dStr = d.toFixed(2);
        setDistanceStr(dStr);

        // Fill elevation gain & open trail section
        const gain = unit === 'mi' ? Math.round(trail.elevationGain / FT_TO_M) : trail.elevationGain;
        setElevGainStr(gain > 0 ? Math.round(gain).toString() : '');

        // Map activity type to terrain
        const terrainMap: Record<string, TerrainType> = {
            Running: 'road',
            TrailRunning: 'trail',
            Hiking: 'trail',
            Cycling: 'road',
            FunRun: 'road',
            ObstacleCourse: 'trail',
            CrossCountryRun: 'gravel',
        };
        setTerrain(terrainMap[trail.activityType] ?? 'trail');

        if (gain > 0) setTrailOpen(true);

        // Distance (from the trail) and time (estimated below) are the given
        // inputs here; pace is always the derived display value. Set this
        // explicitly rather than promoting one field at a time, since both
        // distance and time are being filled together.
        setDrivers(['distance', 'time']);
        setTouched({ pace: false, distance: true, time: true });
        // #2137: Distance+Time are genuine given inputs here (filled from the trail picker/the
        // estimate below), not self-healed - latch everTouched the same way, mirroring applyExample().
        setEverTouched({ pace: false, distance: true, time: true });

        // Estimate time from distance + elevation + activity type
        const estMinutes = estimateDurationMinutes(trail.distance * 1000, trail.elevationGain, trail.activityType);
        if (estMinutes !== null) {
            const estTime = formatTime(estMinutes);
            setTimeStr(estTime);

            // Compute pace from distance + estimated time
            const estPace = estMinutes / d;
            setPaceStr(formatPace(estPace));
        } else {
            setTimeStr('');
            setPaceStr('');
        }
    };

    const stepPace = (direction: 1 | -1) => {
        const current = parseTime(paceStr) ?? 5;
        const stepped = Math.max(0.25, current + direction * (5 / 60)); // step by 5 seconds
        const newPace = formatPace(stepped);
        setPaceStr(newPace);
        const nextDrivers = promote('pace', newPace);
        const derived = derivedFieldOf(nextDrivers);
        if (derived !== 'pace') compute(derived, newPace, distanceStr, timeStr);
    };

    const stepDistance = (direction: 1 | -1) => {
        const current = parseDecimal(distanceStr) || 0;
        const stepped = Math.max(0, current + direction);
        const newDist = stepped % 1 === 0 ? stepped.toString() : stepped.toFixed(2);
        setDistanceStr(newDist);
        const nextDrivers = promote('distance', newDist);
        const derived = derivedFieldOf(nextDrivers);
        if (derived !== 'distance') compute(derived, paceStr, newDist, timeStr);
    };

    const stepTime = (direction: 1 | -1) => {
        const current = parseTime(timeStr) ?? 30;
        const stepped = Math.max(1, current + direction); // step by 1 minute
        const newTime = formatTime(stepped);
        setTimeStr(newTime);
        const nextDrivers = promote('time', newTime);
        const derived = derivedFieldOf(nextDrivers);
        if (derived !== 'time') compute(derived, paceStr, distanceStr, newTime);
    };

    const stepElevation = (direction: 1 | -1) => {
        const current = parseInt(elevGainStr) || 0;
        const step = unit === 'mi' ? Math.round(100 * FT_TO_M) : 100; // 100m or ~100ft
        const stepped = Math.max(0, current + direction * step);
        setElevGainStr(stepped > 0 ? stepped.toString() : '');
    };

    // Trail-adjusted time calculation
    const trailAdjusted = useMemo(() => {
        const flatTime = parseTime(timeStr);
        const dist = parseDistance(distanceStr);
        const elevGain = parseInt(elevGainStr) || 0;
        const elevGainMeters = unit === 'mi' ? elevGain * FT_TO_M : elevGain;

        // #2116: `!dist` collapsed a literal 0 distance back to "absent", the same bug fixed in
        // compute() by #2112. Use an explicit null-check so dist === 0 proceeds...
        if (!flatTime || dist === null) return null;
        // ...but bail out here instead, before adjustedTime / dist below can divide by zero.
        if (dist === 0) return null;

        const terrainFactor = TERRAIN_FACTORS[terrain];
        const climbMinutes = (elevGainMeters / 100) * CLIMB_FACTOR;
        const adjustedTime = flatTime * terrainFactor + climbMinutes;
        const adjustedPace = adjustedTime / dist;
        const addedMinutes = adjustedTime - flatTime;

        if (addedMinutes < 0.1) return null;

        return {
            adjustedTime: formatTime(adjustedTime),
            adjustedPace: formatPace(adjustedPace),
            addedMinutes: formatTime(addedMinutes),
            terrainPct: Math.round((terrainFactor - 1) * 100),
            climbMinutes: climbMinutes > 0 ? formatTime(climbMinutes) : null,
        };
    }, [timeStr, distanceStr, elevGainStr, terrain, unit]);

    // Computed splits display
    const pace = parseTime(paceStr);
    const dist = parseDistance(distanceStr);
    const splits: { label: string; time: string }[] = [];
    if (pace && dist && dist > 1) {
        const marathonKm = unit === 'mi' ? 42.195 / MI_TO_KM : 42.195;
        const step = dist > marathonKm ? 5 : 1;
        const fullUnits = Math.floor(dist);
        for (let i = step; i <= Math.min(fullUnits, 500); i += step) {
            splits.push({ label: `${i} ${unit}`, time: formatTime(pace * i) });
        }
        if (dist > fullUnits || fullUnits % step !== 0) {
            splits.push({ label: `${dist} ${unit}`, time: formatTime(pace * dist) });
        }
    }

    const handleReset = () => {
        setPaceStr('');
        setDistanceStr('');
        setTimeStr('');
        setElevGainStr('');
        setTerrain('trail');
        setSearchParams({});
        setSelectedTrail(null);
        setTrailInputValue('');
        setTrailOpen(false);
        setDrivers(DEFAULT_DRIVERS);
        setTouched(DEFAULT_TOUCHED);
        setEverTouched(DEFAULT_TOUCHED); // #2137: AC5 (#2105) - no leftover driver state post-reset.
    };

    return (
        <Box sx={{ maxWidth: 480, mx: 'auto' }}>
            <Paper sx={{ p: 3 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                    <Typography variant="subtitle2" color="text.secondary">
                        {t('tools.paceCalc.subtitle')}
                    </Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <IconButton
                            size="small"
                            onClick={handleReset}
                            title={t('common.reset')}
                            disabled={!paceStr && !distanceStr && !timeStr}
                        >
                            <RestartAlt fontSize="small" />
                        </IconButton>
                        <ToggleButtonGroup value={unit} exclusive onChange={handleUnitToggle} size="small">
                            <ToggleButton value="km">km</ToggleButton>
                            <ToggleButton value="mi">mi</ToggleButton>
                        </ToggleButtonGroup>
                    </Box>
                </Box>

                {/* Example scenarios */}
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
                    {[
                        { label: t('tools.paceCalc.examples.paceFor10k'),  pace: '',      distance: '10',           time: '50:00' },
                        { label: t('tools.paceCalc.examples.timeForHalf'), pace: '4:20',  distance: '21.0975',      time: ''      },
                        { label: t('tools.paceCalc.examples.distIn1h'),    pace: '5:30',  distance: '',             time: '1:00:00' },
                    ].map(ex => (
                        <Chip
                            key={ex.label}
                            label={ex.label}
                            size="small"
                            variant="outlined"
                            onClick={() => applyExample(ex.pace, ex.distance, ex.time)}
                            sx={{ cursor: 'pointer' }}
                        />
                    ))}
                </Box>

                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <TextField
                        label={t('tools.paceCalc.pace', { unit: unit === 'km' ? 'km' : 'mi' })}
                        placeholder="5:30"
                        value={paceStr}
                        onChange={(e) => handlePaceChange(e.target.value)}
                        helperText={t('tools.paceCalc.paceHelp')}
                        fullWidth
                        data-testid="field-pace"
                        {...derivedCueSx('pace')}
                        InputProps={{
                            endAdornment: (
                                <InputAdornment position="end">
                                    <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                                        <IconButton data-testid="pace-step-up" size="small" onClick={() => stepPace(-1)} sx={{ p: 0 }}>
                                            <KeyboardArrowUp sx={{ fontSize: 18 }} />
                                        </IconButton>
                                        <IconButton data-testid="pace-step-down" size="small" onClick={() => stepPace(1)} sx={{ p: 0 }}>
                                            <KeyboardArrowDown sx={{ fontSize: 18 }} />
                                        </IconButton>
                                    </Box>
                                </InputAdornment>
                            ),
                        }}
                    />
                    <TimeSlider
                        value={paceStr}
                        onChange={handlePaceChange}
                        min={120}
                        max={540}
                        step={5}
                        parseTime={parseTime}
                    />

                    {trailOptions.length > 0 && (
                        <Autocomplete
                            options={trailOptions}
                            value={selectedTrail}
                            onChange={handleTrailSelect}
                            inputValue={trailInputValue}
                            onInputChange={(_, v) => setTrailInputValue(v)}
                            getOptionLabel={(o) => o.name}
                            renderOption={(props, option) => (
                                <li {...props} key={option.name}>
                                    <Box sx={{ width: '100%' }}>
                                        <Typography variant="body2">{option.name}</Typography>
                                        <Typography variant="caption" color="text.secondary">
                                            {option.distance.toFixed(1)} km · ↑{Math.round(option.elevationGain)}m
                                        </Typography>
                                    </Box>
                                </li>
                            )}
                            renderInput={(params) => (
                                <TextField
                                    {...params}
                                    label={t('tools.paceCalc.pickTrail')}
                                    placeholder={t('tools.paceCalc.searchTrail')}
                                    size="small"
                                />
                            )}
                            size="small"
                            clearOnBlur={false}
                        />
                    )}

                    <Box>
                        <TextField
                            label={t('tools.paceCalc.distance', { unit })}
                            placeholder="10"
                            value={distanceStr}
                            onChange={(e) => handleDistanceChange(e.target.value)}
                            fullWidth
                            data-testid="field-distance"
                            {...derivedCueSx('distance')}
                            inputProps={{ inputMode: 'decimal' }}
                            InputProps={{
                                endAdornment: (
                                    <InputAdornment position="end">
                                        <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                                            <IconButton data-testid="distance-step-up" size="small" onClick={() => stepDistance(1)} sx={{ p: 0 }}>
                                                <KeyboardArrowUp sx={{ fontSize: 18 }} />
                                            </IconButton>
                                            <IconButton data-testid="distance-step-down" size="small" onClick={() => stepDistance(-1)} sx={{ p: 0 }}>
                                                <KeyboardArrowDown sx={{ fontSize: 18 }} />
                                            </IconButton>
                                        </Box>
                                    </InputAdornment>
                                ),
                            }}
                        />
                        <Box sx={{ display: 'flex', gap: 0.5, mt: 1, flexWrap: 'nowrap', overflowX: 'auto', pb: 0.5 }}>
                            {PRESETS.map(p => (
                                <Chip
                                    key={p.key}
                                    label={t(`tools.paceCalc.presets.${p.key}`)}
                                    size="small"
                                    variant="outlined"
                                    onClick={() => handlePreset(p.km)}
                                    sx={{ cursor: 'pointer' }}
                                />
                            ))}
                        </Box>
                    </Box>

                    <TextField
                        label={t('tools.paceCalc.time')}
                        placeholder="55:00"
                        value={timeStr}
                        onChange={(e) => handleTimeChange(e.target.value)}
                        helperText={t('tools.paceCalc.timeHelp')}
                        data-testid="field-time"
                        {...derivedCueSx('time')}
                        fullWidth
                        InputProps={{
                            endAdornment: (
                                <InputAdornment position="end">
                                    <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                                        <IconButton data-testid="time-step-up" size="small" onClick={() => stepTime(1)} sx={{ p: 0 }}>
                                            <KeyboardArrowUp sx={{ fontSize: 18 }} />
                                        </IconButton>
                                        <IconButton data-testid="time-step-down" size="small" onClick={() => stepTime(-1)} sx={{ p: 0 }}>
                                            <KeyboardArrowDown sx={{ fontSize: 18 }} />
                                        </IconButton>
                                    </Box>
                                </InputAdornment>
                            ),
                        }}
                    />
                    <TimeSlider
                        value={timeStr}
                        onChange={handleTimeChange}
                        min={dist ? Math.max(60, Math.round(dist * 2.5 * 60)) : 300}
                        max={dist ? Math.round(dist * 12 * 60) : 43200}
                        step={dist && dist <= 10 ? 5 : 15}
                        parseTime={parseTime}
                    />
                </Box>
            </Paper>

            {/* Trail Adjustments */}
            <Paper sx={{ mt: 2, overflow: 'hidden' }}>
                <Box
                    onClick={() => setTrailOpen(!trailOpen)}
                    sx={{
                        display: 'flex', alignItems: 'center', gap: 1, p: 2,
                        cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' },
                    }}
                >
                    <Terrain fontSize="small" color="action" />
                    <Typography variant="subtitle2" sx={{ flex: 1 }}>
                        {t('tools.paceCalc.trailAdjust')}
                    </Typography>
                    <ExpandMore sx={{
                        transform: trailOpen ? 'rotate(180deg)' : 'none',
                        transition: 'transform 0.2s',
                        fontSize: 20,
                    }} />
                </Box>
                <Collapse in={trailOpen}>
                    <Box sx={{ px: 2, pb: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <Typography variant="body2" color="text.secondary">
                            {t('tools.paceCalc.trailAdjustDesc')}
                        </Typography>
                        {/* Terrain type */}
                        <Box>
                            <Typography variant="caption" color="text.secondary" sx={{ mb: 0.5, display: 'block' }}>
                                {t('tools.paceCalc.terrain')}
                            </Typography>
                            <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                                {(Object.keys(TERRAIN_FACTORS) as TerrainType[]).map(tt => (
                                    <Chip
                                        key={tt}
                                        label={`${TERRAIN_EMOJIS[tt]} ${t(`tools.paceCalc.terrains.${tt}`)}`}
                                        size="small"
                                        variant={terrain === tt ? 'filled' : 'outlined'}
                                        color={terrain === tt ? 'primary' : 'default'}
                                        onClick={() => setTerrain(tt)}
                                        sx={{ cursor: 'pointer' }}
                                    />
                                ))}
                            </Box>
                            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
                                {terrain !== 'road' && `+${Math.round((TERRAIN_FACTORS[terrain] - 1) * 100)}%`}
                            </Typography>
                        </Box>

                        {/* Elevation gain */}
                        <TextField
                            label={t('tools.paceCalc.elevGain', { unit: unit === 'mi' ? 'ft' : 'm' })}
                            placeholder={unit === 'mi' ? '1500' : '500'}
                            value={elevGainStr}
                            onChange={(e) => setElevGainStr(e.target.value)}
                            fullWidth
                            inputProps={{ inputMode: 'numeric' }}
                            InputProps={{
                                endAdornment: (
                                    <InputAdornment position="end">
                                        <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                                            <IconButton size="small" onClick={() => stepElevation(1)} sx={{ p: 0 }}>
                                                <KeyboardArrowUp sx={{ fontSize: 18 }} />
                                            </IconButton>
                                            <IconButton size="small" onClick={() => stepElevation(-1)} sx={{ p: 0 }}>
                                                <KeyboardArrowDown sx={{ fontSize: 18 }} />
                                            </IconButton>
                                        </Box>
                                    </InputAdornment>
                                ),
                            }}
                        />

                        {/* Adjusted results */}
                        {trailAdjusted && (
                            <Box sx={{
                                bgcolor: 'action.hover', borderRadius: 1, p: 1.5,
                                display: 'flex', flexDirection: 'column', gap: 0.5,
                            }}>
                                <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                                    {selectedTrail
                                        ? t('tools.paceCalc.adjustedSummaryTrail', {
                                            trail: selectedTrail.name,
                                            terrain: t(`tools.paceCalc.terrains.${terrain}`).toLowerCase(),
                                            elevation: elevGainStr || '0',
                                            elevUnit: unit === 'mi' ? 'ft' : 'm',
                                            time: trailAdjusted.adjustedTime,
                                            pace: trailAdjusted.adjustedPace,
                                        })
                                        : t('tools.paceCalc.adjustedSummary', {
                                            terrain: t(`tools.paceCalc.terrains.${terrain}`).toLowerCase(),
                                            elevation: elevGainStr || '0',
                                            elevUnit: unit === 'mi' ? 'ft' : 'm',
                                            time: trailAdjusted.adjustedTime,
                                            pace: trailAdjusted.adjustedPace,
                                        })
                                    }
                                </Typography>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <Typography variant="body2" color="text.secondary">
                                        {t('tools.paceCalc.adjustedTime')}
                                    </Typography>
                                    <Typography variant="body2" fontWeight={700} fontFamily="monospace">
                                        {trailAdjusted.adjustedTime}
                                    </Typography>
                                </Box>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <Typography variant="body2" color="text.secondary">
                                        {t('tools.paceCalc.adjustedPace')}
                                    </Typography>
                                    <Typography variant="body2" fontFamily="monospace">
                                        {trailAdjusted.adjustedPace}
                                    </Typography>
                                </Box>
                                <Divider sx={{ my: 0.5 }} />
                                <Typography variant="caption" color="text.secondary">
                                    +{trailAdjusted.addedMinutes}
                                    {trailAdjusted.terrainPct > 0 && ` (${t('tools.paceCalc.terrainLabel')}: +${trailAdjusted.terrainPct}%`}
                                    {trailAdjusted.climbMinutes && `${trailAdjusted.terrainPct > 0 ? ', ' : ' ('}${t('tools.paceCalc.climbLabel')}: +${trailAdjusted.climbMinutes}`}
                                    {(trailAdjusted.terrainPct > 0 || trailAdjusted.climbMinutes) && ')'}
                                </Typography>
                            </Box>
                        )}
                    </Box>
                </Collapse>
            </Paper>

            {splits.length > 0 && pace && dist && (
                <Paper sx={{ p: 2, mt: 2 }}>
                    <Typography variant="subtitle2" gutterBottom>
                        {t('tools.paceCalc.splits')}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                        {t('tools.paceCalc.summaryText', {
                            pace: paceStr,
                            unit: unit === 'km' ? 'km' : 'mi',
                            distance: distanceStr,
                            time: formatTime(pace * dist),
                        })}
                    </Typography>
                    <Divider sx={{ mb: 1 }} />
                    <Table size="small">
                        <TableBody>
                            {splits.map((s, i) => {
                                const isLast = i === splits.length - 1 && splits.length > 1;
                                return (
                                    <TableRow
                                        key={i}
                                        sx={{
                                            ...(isLast && { bgcolor: 'action.selected', fontWeight: 700 }),
                                            '&:last-child td': { borderBottom: 0 },
                                        }}
                                    >
                                        <TableCell sx={{ py: 0.5, pl: 1, width: 80 }}>
                                            <Typography variant="body2" color="text.secondary" fontWeight={isLast ? 700 : 400}>
                                                {s.label}
                                            </Typography>
                                        </TableCell>
                                        <TableCell sx={{ py: 0.5 }} align="right">
                                            <Typography variant="body2" fontFamily="monospace" fontWeight={isLast ? 700 : 400}>
                                                {s.time}
                                            </Typography>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </Paper>
            )}
        </Box>
    );
}
