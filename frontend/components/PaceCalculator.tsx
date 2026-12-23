import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { Box, TextField, Typography, Paper, ToggleButtonGroup, ToggleButton, Chip, Divider, IconButton, InputAdornment, Table, TableBody, TableRow, TableCell, Collapse, Autocomplete } from '@mui/material';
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

// #2144: which field the calculator currently solves for - chosen explicitly via the mode
// toggle below, rather than inferred from which two fields were most recently edited by a
// state machine tracking edit history.
type Mode = 'pace' | 'distance' | 'time';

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

// #2144 follow-up: the colon-based formatTime() above stays exactly as-is for the splits table,
// the trail-adjustment panel, and the editable Time field's own value/placeholder - this is a
// separate, human-readable formatter used only for the bold result value and its sentence in the
// result block. Drops a leading zero unit (30sec, not 0min 30sec) but keeps trailing zero units
// (50min 0sec), since only the leading one is ever visually noisy.
function formatTimeHuman(minutes: number, units: { hr: string; min: string; sec: string }): string {
    if (minutes < 0) return '—';
    const totalSeconds = Math.round(minutes * 60);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    const segments: string[] = [];
    if (h > 0) segments.push(`${h} ${units.hr}`);
    if (h > 0 || m > 0) segments.push(`${m} ${units.min}`);
    segments.push(`${s} ${units.sec}`);
    return segments.join(' ');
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

// #2144: each example's `mode` is the mode it's shown in (i.e. the field it leaves blank) - see
// the filter in the JSX below.
const EXAMPLES: { key: string; mode: Mode; pace: string; distance: string; time: string }[] = [
    { key: 'paceFor10k', mode: 'pace', pace: '', distance: '10', time: '50:00' },
    { key: 'timeForHalf', mode: 'time', pace: '4:20', distance: '21.0975', time: '' },
    { key: 'distIn1h', mode: 'distance', pace: '5:30', distance: '', time: '1:00:00' },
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
    const [searchParams, setSearchParams] = useSearchParams();

    const [paceStr, setPaceStr] = useState(() => {
        const p = searchParams.get('pace'); return p ? p.replace(/-/g, ':') : '';
    });
    const [distanceStr, setDistanceStr] = useState(() => searchParams.get('dist') ?? '');
    const [timeStr, setTimeStr] = useState(() => {
        const p = searchParams.get('time'); return p ? p.replace(/-/g, ':') : '';
    });
    const [unit, setUnit] = useState<'km' | 'mi'>(() => (searchParams.get('unit') as 'km' | 'mi') ?? 'km');

    // #2144: which field is currently solved-for, chosen explicitly by the user via the mode
    // toggle below rather than inferred from edit order. The other two fields are always
    // editable inputs; switching mode never clears any of the three field values.
    const [mode, setMode] = useState<Mode>(() => {
        const m = searchParams.get('calc');
        return m === 'pace' || m === 'distance' || m === 'time' ? m : 'time';
    });

    // Trail adjustments
    const [trailOpen, setTrailOpen] = useState(false);
    const [elevGainStr, setElevGainStr] = useState('');
    const [terrain, setTerrain] = useState<TerrainType>('trail');

    const [trailInputValue, setTrailInputValue] = useState('');
    const [trailOptions, setTrailOptions] = useState<TrailOption[]>([]);
    const [selectedTrail, setSelectedTrail] = useState<TrailOption | null>(null);

    // PR #2145 review round 2: handleTrailSelect below computes Pace itself, from the trail's
    // unrounded distance/elevation, and sets it via setPaceStr - deliberately more precise than
    // what the generic compute() below would derive from the rounded distance/time strings it
    // also sets. But handleTrailSelect also calls setMode('pace'), which fires the mode-change
    // effect, which unconditionally recomputes Pace from those same rounded strings - silently
    // overwriting the precise value with a slightly different one. This ref lets handleTrailSelect
    // tell that effect "skip your recompute once, I already set every field deliberately."
    const skipModeEffectRecompute = useRef(false);

    // #2147, #2148 review: the mode-change effect below has `[mode]` as its dependency array,
    // which also fires it once on mount, not only on mode changes. On mount, paceStr/distanceStr/
    // timeStr are whatever the `pace`/`dist`/`time` URL params (or blank defaults) already
    // produced. compute()'s formatting isn't always a no-op round-trip on an already-consistent
    // triple (its Distance branch always applies `.toFixed(2)`, so a shared link's `dist=10` would
    // silently become "10.00" on load, and the URL-sync effect would then rewrite the URL to
    // match, even though the user did nothing) - and note that compute()'s own
    // preserveIfDerivedHasValue flag doesn't guard against this: it only stops the derived field
    // from being *blanked*, not from being *overwritten* with a freshly-formatted value when the
    // other two fields are both already valid (see its branches above). So the mount-time run
    // below checks the derived field's blankness itself, before ever calling compute(), rather
    // than delegating that decision to the flag. The ordinary case - a shared link supplying only
    // the two given fields for the current mode, derived field blank - still needs its result
    // computed on load (PR #2148 discussion_r5007697748), so skip compute() only when the derived
    // field already holds a real value to preserve.
    const isInitialMount = useRef(true);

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
            .catch((err) => {
                // #4 (PR #2145 follow-up): the trail picker is optional - a fetch failure here must
                // never break the calculator - but swallowing it completely left this undiagnosable
                // from the outside (the picker just silently never appears, in every mode). Warn so
                // it shows up in the console instead of looking like a pace/time-mode-specific bug.
                console.warn('PaceCalculator: failed to load trail options for the trail picker', err);
            });
    }, []);

    // Sync to URL
    useEffect(() => {
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (paceStr) next.set('pace', paceStr.replace(/:/g, '-')); else next.delete('pace');
            if (distanceStr) next.set('dist', distanceStr); else next.delete('dist');
            if (timeStr) next.set('time', timeStr.replace(/:/g, '-')); else next.delete('time');
            if (unit !== 'km') next.set('unit', unit); else next.delete('unit');
            if (mode !== 'time') next.set('calc', mode); else next.delete('calc');
            return next;
        }, { replace: true });
    }, [paceStr, distanceStr, timeStr, unit, mode]); // eslint-disable-line react-hooks/exhaustive-deps

    // Recomputes whichever field `derived` names from the other two. Unlike the driver-pair
    // approach this replaced, `derived` is always just `mode` - never inferred - but compute()
    // itself stays generic so mode changes, direct edits, presets, and the trail picker can all
    // reuse it the same way.
    const compute = useCallback((derived: Mode, pVal: string, dVal: string, tVal: string, preserveIfDerivedHasValue = false) => {
        // #2109: blank-detection has to match the convention used elsewhere (val.trim() === '')
        // rather than "parseTime/parseDecimal returned null" - an input can be non-blank yet
        // transiently unparseable while the user is still mid-keystroke (e.g. an extra ':' typed
        // into Pace), and that must NOT blank the other, unrelated field below.
        const paceBlank = pVal.trim() === '';
        const distBlank = dVal.trim() === '';
        const timeBlank = tVal.trim() === '';

        const pace = parseTime(pVal);
        const dist = parseDistance(dVal);
        const time = parseTime(tVal);

        // Review on PR #2145 (discussion_r5005660608): the mode-change effect calls compute()
        // with `derived === mode`, i.e. it asks compute() to solve for the very field the user
        // just switched onto. If that field already holds a real value typed before the switch,
        // and the *other* two don't have enough data to derive a fresh one, the blank-checks
        // below must not wipe it - that would silently erase input the user never touched for
        // this mode. preserveIfDerivedHasValue is true only on that mode-switch call path; direct
        // edits (handlePaceChange etc.), presets, and the trail picker never pass it, so #2107's
        // original blank-on-clear behaviour for those paths is unchanged.
        if (derived === 'time') {
            if (paceBlank || distBlank) { if (!(preserveIfDerivedHasValue && !timeBlank)) setTimeStr(''); }
            else if (pace !== null && dist !== null) setTimeStr(formatTime(pace * dist));
        } else if (derived === 'pace') {
            if (timeBlank || distBlank) { if (!(preserveIfDerivedHasValue && !paceBlank)) setPaceStr(''); }
            // #2112 follow-up: dist === 0 is now a representable value (see parseDistance()), but
            // dividing by it produces Infinity/NaN rather than a sane pace - blank instead.
            else if (time !== null && dist !== null && dist !== 0) setPaceStr(formatPace(time / dist));
            // #2153: this sub-branch used to carry the same preserveIfDerivedHasValue guard as the
            // timeBlank||distBlank one above, copied from it rather than deliberately chosen - but
            // it's reached only once both other fields are already non-blank (dist===0 is a literal
            // value, not missing data), which is exactly the case the guard above exists for, not
            // this one. Its sibling valid-compute branch just above never respects preserve either
            // (see #2150/#2152), so this blank-on-zero-divisor shouldn't either.
            else if (dist === 0) setPaceStr('');
        } else {
            if (paceBlank || timeBlank) { if (!(preserveIfDerivedHasValue && !distBlank)) setDistanceStr(''); }
            // Symmetric guard: pace === 0 is reachable via literal "0:00" (see parseTime()), and
            // time/pace would divide by zero the same way time/dist does above.
            else if (pace !== null && time !== null && pace !== 0) setDistanceStr((time / pace).toFixed(2));
            // #2153: symmetric with the pace branch's fix above - preserve only ever protected the
            // missing-data (paceBlank||timeBlank) branch above, not this zero-divisor one.
            else if (pace === 0) setDistanceStr('');
        }
    }, []);

    // #2150: a shared link can supply all three of pace/distance/time at once, and nothing stops
    // them from being mathematically contradictory (e.g. ?calc=distance&pace=5-00&time=50-00&
    // dist=999 - 999 doesn't match what 50:00 @ 5:00/km implies, which is 10). That's distinct from
    // the blank-field case the comment above already covers: here the derived field is non-blank,
    // so the blank-check alone leaves it exactly as loaded, contradiction and all. Decision
    // (issue #2150): correct it on load, the same way #2144 originally auto-corrected every
    // shared link before #2147/#2148 narrowed the mount-time run to the blank case only - a shared
    // link is meant to represent one coherent scenario, and silently showing a self-contradictory
    // result is worse than a surprise correction. isDerivedConsistent() below compares the loaded
    // derived value against what compute() would produce from the other two, with a tolerance wide
    // enough to absorb the rounding formatTime/formatPace/toFixed(2) already introduce, so an
    // already-correct value (the #2147 case, see the test above this one) still isn't recomputed.
    function isDerivedConsistent(m: Mode, pVal: string, dVal: string, tVal: string): boolean {
        const paceVal = parseTime(pVal);
        const distVal = parseDistance(dVal);
        const timeVal = parseTime(tVal);
        if (m === 'time') {
            // #2153: no zero carve-out needed here, unlike the pace/distance branches below -
            // compute()'s time branch (:242-244) multiplies pace*dist rather than dividing, so
            // paceVal === 0 or distVal === 0 are both fine, ordinary inputs to the formula right
            // below (time === 0 is itself a perfectly representable, non-error result).
            if (paceVal === null || distVal === null || timeVal === null) return true; // can't check - leave to the blank/unparseable handling below
            return Math.abs(timeVal - paceVal * distVal) < 0.02; // ~1 second, formatTime's rounding
        }
        if (m === 'pace') {
            if (timeVal === null || distVal === null || paceVal === null) return true;
            // #2153: distVal === 0 used to fall into the "can't check, leave it" return above, same
            // as distVal === null - but it isn't absent, it's a real divide-by-zero case, and
            // compute()'s own pace branch (:249-250) always blanks pace for it. Report
            // inconsistent so the mount check forces that same correction instead of leaving a
            // stale non-blank pace from the URL on screen.
            if (distVal === 0) return false;
            return Math.abs(paceVal - timeVal / distVal) < 0.02; // ~1 second, formatPace's rounding
        }
        // m === 'distance'
        if (paceVal === null || timeVal === null || distVal === null) return true;
        // #2153: symmetric with the pace branch above - paceVal === 0 is a divide-by-zero case,
        // not an absent value, and compute()'s distance branch (:255-256) always blanks for it.
        if (paceVal === 0) return false;
        return Math.abs(distVal - timeVal / paceVal) < 0.01; // ~1 hundredth of a km, toFixed(2)'s rounding
    }

    // #2144: mode replaces the driver-pair inference entirely - switching mode never touches any
    // field value, it just changes which field compute() solves for next. Recompute immediately
    // so the newly-hidden field's state (and the result block below) reflect the new mode right
    // away, using whatever the other two fields currently hold.
    useEffect(() => {
        // See isInitialMount's declaration above - on mount, compute() only if the derived field
        // is actually blank (the shared-link case that needs its result filled in, #2149) or holds
        // a value that's internally inconsistent with the other two (#2150, see isDerivedConsistent
        // above); if it already holds a real, consistent value, leave it exactly as loaded rather
        // than letting compute() reformat it. Either way, never fall through to the unconditional
        // mode-switch call below.
        if (isInitialMount.current) {
            isInitialMount.current = false;
            const derivedStr = mode === 'pace' ? paceStr : mode === 'distance' ? distanceStr : timeStr;
            if (derivedStr.trim() === '' || !isDerivedConsistent(mode, paceStr, distanceStr, timeStr)) {
                compute(mode, paceStr, distanceStr, timeStr, true);
            }
            return;
        }
        // See skipModeEffectRecompute's declaration above - handleTrailSelect already set every
        // field deliberately (using unrounded trail data) before switching mode; recomputing here
        // too would clobber that with a less precise value derived from the rounded strings.
        if (skipModeEffectRecompute.current) {
            skipModeEffectRecompute.current = false;
            return;
        }
        compute(mode, paceStr, distanceStr, timeStr, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode]);

    const handleModeChange = (_: React.MouseEvent<HTMLElement>, newMode: Mode | null) => {
        if (!newMode) return;
        setMode(newMode);
    };

    const handlePaceChange = (val: string) => {
        setPaceStr(val);
        compute(mode, val, distanceStr, timeStr);
    };

    const handleDistanceChange = (val: string) => {
        setDistanceStr(val);
        compute(mode, paceStr, val, timeStr);
    };

    const handleTimeChange = (val: string) => {
        setTimeStr(val);
        compute(mode, paceStr, distanceStr, val);
    };

    const handleUnitToggle = (_: React.MouseEvent<HTMLElement>, newUnit: 'km' | 'mi' | null) => {
        if (!newUnit || newUnit === unit) return;
        const pace = parseTime(paceStr);
        const dist = parseDistance(distanceStr);

        // #2151 review (discussion_r5032297100): converting pace AND distance independently here,
        // regardless of `mode`, rounds both to their own precision (formatPace to the nearest
        // second, distance via toFixed(2)) - even when they started out perfectly consistent,
        // converting both by the same factor and then rounding each separately can leave them
        // inconsistent with each other by more than isDerivedConsistent()'s tolerance (that
        // tolerance was calibrated for a single value's own rounding, not for two independently-
        // rounded converted values compounding). A shared link produced right after a toggle could
        // then get silently "corrected" on reload to a value different from what the toggle itself
        // produced. Fix: convert only the two fields `mode` treats as given (never the field mode
        // derives), then recompute the derived field fresh via compute() so it's consistent by
        // construction instead of independently converted-and-rounded. timeStr is unit-independent
        // and never needs converting, but still gets recomputed via compute() when mode === 'time'
        // for the same reason - exact consistency by construction, not by hoping two independent
        // roundings happen to agree. Passes preserveIfDerivedHasValue=true below (PR #2151 review,
        // vercel[bot] on pullrequestreview-6479323386): if the other two fields are still
        // incomplete (the #2144/#2145 "preserved, incomplete" state - mode's own field already
        // holds a value typed before an earlier mode switch, preserved rather than blanked),
        // compute() can't derive a fresh value here either, and without this flag its blank-check
        // would erase that preserved value a second time, on a unit toggle that never touched it.
        let newPaceStr = paceStr;
        let newDistanceStr = distanceStr;

        if (newUnit === 'mi' && unit === 'km') {
            // #2116: `if (dist)` treated a literal 0 distance the same as absent, skipping the
            // conversion - dist === 0 is a real value here (see parseDistance()) and must convert too.
            if (mode !== 'distance' && dist !== null) newDistanceStr = (dist / MI_TO_KM).toFixed(2);
            if (mode !== 'pace' && pace) newPaceStr = formatPace(pace * MI_TO_KM);
        } else if (newUnit === 'km' && unit === 'mi') {
            if (mode !== 'distance' && dist !== null) newDistanceStr = (dist * MI_TO_KM).toFixed(2);
            if (mode !== 'pace' && pace) newPaceStr = formatPace(pace / MI_TO_KM);
        }

        setUnit(newUnit);
        setPaceStr(newPaceStr);
        setDistanceStr(newDistanceStr);
        compute(mode, newPaceStr, newDistanceStr, timeStr, true);
    };

    const handlePreset = (km: number) => {
        const d = unit === 'mi' ? km / MI_TO_KM : km;
        const dStr = d % 1 === 0 ? d.toString() : d.toFixed(2);
        setDistanceStr(dStr);
        compute(mode, paceStr, dStr, timeStr);
    };

    // #2144: each example chip is only ever shown while `mode` already matches its blank field
    // (see the examples array in the JSX below), so compute(mode, ...) always solves for exactly
    // that blank field here - no driver bookkeeping needed.
    const applyExample = (pace: string, distance: string, time: string) => {
        setPaceStr(pace);
        setDistanceStr(distance);
        setTimeStr(time);
        compute(mode, pace, distance, time);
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

        // Distance (from the trail) and time (estimated below) are the given inputs here; pace is
        // always the derived display value - switch explicitly into Pace mode so the toggle
        // reflects that (the trail picker itself is hidden in Distance mode, so mode is never
        // already 'distance' here). Only arm the skip-flag when this actually changes mode (i.e.
        // the effect below will actually fire) - if mode is already 'pace', setMode is a no-op and
        // the effect never runs, so an unconditionally-armed flag would wrongly suppress the next
        // *real* mode-change effect run instead (e.g. the user then clicking Time or Distance).
        if (mode !== 'pace') skipModeEffectRecompute.current = true;
        setMode('pace');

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
        compute(mode, newPace, distanceStr, timeStr);
    };

    const stepDistance = (direction: 1 | -1) => {
        const current = parseDecimal(distanceStr) || 0;
        const stepped = Math.max(0, current + direction);
        const newDist = stepped % 1 === 0 ? stepped.toString() : stepped.toFixed(2);
        setDistanceStr(newDist);
        compute(mode, paceStr, newDist, timeStr);
    };

    const stepTime = (direction: 1 | -1) => {
        const current = parseTime(timeStr) ?? 30;
        const stepped = Math.max(1, current + direction); // step by 1 minute
        const newTime = formatTime(stepped);
        setTimeStr(newTime);
        compute(mode, paceStr, distanceStr, newTime);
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

    // #2144: the result block below the mode selector always shows whichever field `mode` names,
    // bolded, plus a sentence template built from the other two values (each carrying its own
    // unit, since the templates only have one placeholder per value). Falls back to an em dash
    // when the other two don't yet resolve to a real value.
    const paceDisplay = paceStr ? `${paceStr}/${unit}` : '—';
    const distanceDisplay = distanceStr ? `${distanceStr} ${unit}` : '—';
    // #2144 follow-up: the result block shows a human-readable time ("22 min 30 sec") rather than
    // the raw colon string - parsed back to minutes so formatTimeHuman() can build it cleanly,
    // rather than string-manipulating the "h:mm:ss"/"m:ss" format. formatTime() itself (colon
    // based) is untouched and still backs the editable Time field, the splits table, and the
    // trail-adjustment panel.
    const timeMinutes = parseTime(timeStr);
    const timeDisplay = timeMinutes !== null
        ? formatTimeHuman(timeMinutes, {
            hr: t('tools.paceCalc.timeUnitHr'),
            min: t('tools.paceCalc.timeUnitMin'),
            sec: t('tools.paceCalc.timeUnitSec'),
        })
        : '—';
    const resultValue = mode === 'pace' ? paceDisplay : mode === 'distance' ? distanceDisplay : timeDisplay;
    const resultSentenceKey = mode === 'pace' ? 'resultPace' : mode === 'distance' ? 'resultDistance' : 'resultTime';
    const resultSentence = t(`tools.paceCalc.${resultSentenceKey}`, {
        pace: paceDisplay,
        distance: distanceDisplay,
        time: timeDisplay,
    });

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
        // #2144: mode is left as-is on Reset - it clears field values, not the user's mode choice.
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

                {/* Mode selector (#2144) - explicit choice of which field is solved for, replacing
                    the old driver-pair inference. Switching mode never clears any field value. */}
                <ToggleButtonGroup
                    value={mode}
                    exclusive
                    onChange={handleModeChange}
                    size="small"
                    fullWidth
                    sx={{ mb: 2 }}
                >
                    <ToggleButton value="pace">{t('tools.paceCalc.mode.pace')}</ToggleButton>
                    <ToggleButton value="distance">{t('tools.paceCalc.mode.distance')}</ToggleButton>
                    <ToggleButton value="time">{t('tools.paceCalc.mode.time')}</ToggleButton>
                </ToggleButtonGroup>

                {/* Result block - always in the same position, directly below the mode selector. */}
                <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 1.5, mb: 2 }} data-testid="pace-calc-result">
                    <Typography variant="h6" fontFamily="monospace" fontWeight={700} data-testid="pace-calc-result-value">
                        {resultValue}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                        {resultSentence}
                    </Typography>
                </Box>

                {/* Example scenarios - each only shown while `mode` matches its blank field. */}
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
                    {EXAMPLES.filter(ex => ex.mode === mode).map(ex => (
                        <Chip
                            key={ex.key}
                            label={t(`tools.paceCalc.examples.${ex.key}`)}
                            size="small"
                            variant="outlined"
                            onClick={() => applyExample(ex.pace, ex.distance, ex.time)}
                            sx={{ cursor: 'pointer' }}
                        />
                    ))}
                </Box>

                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {/* Pace mode solves for Pace - hide the field (and its slider) entirely rather
                        than just disable it, so the DOM reflects the explicit mode choice. The
                        faint background (theme token, so it still reads correctly in dark mode)
                        groups the field with its slider as one visual block. */}
                    {mode !== 'pace' && (
                        <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 1.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <TextField
                                label={t('tools.paceCalc.pace', { unit: unit === 'km' ? 'km' : 'mi' })}
                                placeholder="5:30"
                                value={paceStr}
                                onChange={(e) => handlePaceChange(e.target.value)}
                                helperText={t('tools.paceCalc.paceHelp')}
                                fullWidth
                                data-testid="field-pace"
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
                        </Box>
                    )}

                    {/* Distance mode solves for Distance - hide the trail picker, the field, and
                        the preset pills entirely, not just the field. All three share one faint
                        background block since they're all ways of providing the same value. */}
                    {mode !== 'distance' && (
                        <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 1.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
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
                        </Box>
                    )}

                    {/* Time mode solves for Time - hide the field (and its slider) entirely. Same
                        faint background treatment as the Pace and Distance groups above. */}
                    {mode !== 'time' && (
                        <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 1.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <TextField
                                label={t('tools.paceCalc.time')}
                                placeholder="55:00"
                                value={timeStr}
                                onChange={(e) => handleTimeChange(e.target.value)}
                                helperText={t('tools.paceCalc.timeHelp')}
                                data-testid="field-time"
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
                    )}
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
