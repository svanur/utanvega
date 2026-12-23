// @vitest-environment jsdom
//
// #2144: the driver-pair inference this file used to pin down (drivers/touched/everTouched/
// promoteDriver() in PaceCalculator.tsx, from #2105 and follow-ups #2106/#2107/#2109/#2112/
// #2114/#2135) has been replaced with an explicit mode toggle (`mode: 'pace'|'distance'|'time'`,
// defaulting to 'time') - the user picks which field is solved-for instead of it being inferred
// from edit order. These tests cover the new mode-based behavior in its place.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import { createAppTheme } from '../theme';
import PaceCalculator from './PaceCalculator';

afterEach(cleanup);

void i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// The trail picker's Autocomplete only mounts once /api/v1/trails resolves with options -
// stubbing fetch to resolve empty keeps the DOM (and slider render order) deterministic.
beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: () => Promise.resolve([]) }));
});

// Exposes the router's current search string into the DOM (data-testid="location-search") so
// tests can assert the mode toggle actually syncs to the URL, not just to component state.
function LocationProbe() {
    const location = useLocation();
    return <div data-testid="location-search">{location.search}</div>;
}

function renderCalc(initialEntries: string[] = ['/tools/pace-calculator']) {
    const theme = createAppTheme('light');
    return render(
        <MemoryRouter initialEntries={initialEntries}>
            <ThemeProvider theme={theme}>
                <PaceCalculator />
                <LocationProbe />
            </ThemeProvider>
        </MemoryRouter>
    );
}

const locationSearch = () => screen.getByTestId('location-search').textContent ?? '';

// TimeSlider renders an MUI <Slider>, whose actual value lives on a visually-hidden
// <input type="range"> (its onChange is what calls handleTimeChange/handlePaceChange) - firing a
// 'change' event on that input is the realistic equivalent of dragging the slider thumb.
function rangeInputs(container: HTMLElement): NodeListOf<HTMLInputElement> {
    return container.querySelectorAll('input[type="range"]');
}

const paceField = () => screen.queryByLabelText(/^Pace/) as HTMLInputElement | null;
const distanceField = () => screen.queryByLabelText(/^Distance/) as HTMLInputElement | null;
const timeField = () => screen.queryByLabelText('Time') as HTMLInputElement | null;
const modeButton = (label: 'Pace' | 'Distance' | 'Time') => screen.getByRole('button', { name: label });
const resultValue = () => screen.getByTestId('pace-calc-result-value');

describe('PaceCalculator mode selector (#2144)', () => {
    it('defaults to Time mode when no `calc` URL param is present on load', () => {
        renderCalc();
        expect(timeField()).toBeNull(); // Time is solved-for, so its field is absent from the DOM
        expect(paceField()).not.toBeNull();
        expect(distanceField()).not.toBeNull();
    });

    it('Time mode: the time field and its slider are absent from the DOM, not merely disabled', () => {
        const { container } = renderCalc();
        expect(timeField()).toBeNull();
        // Only Pace's slider remains (one range input), not Pace's + Time's (two).
        expect(rangeInputs(container).length).toBe(1);
    });

    it('Distance mode: the trail picker, distance field, and all six preset pills are absent from the DOM', () => {
        renderCalc(['/tools/pace-calculator?calc=distance']);
        expect(distanceField()).toBeNull();
        expect(screen.queryByLabelText(/Pick a trail/)).toBeNull();
        ['5K', '10K', 'Half', 'Marathon', '100K', '100M'].forEach(label => {
            expect(screen.queryByText(label)).toBeNull();
        });
        expect(paceField()).not.toBeNull();
        expect(timeField()).not.toBeNull();
    });

    it('Pace mode: the pace field and its slider are absent from the DOM', () => {
        const { container } = renderCalc(['/tools/pace-calculator?calc=pace']);
        expect(paceField()).toBeNull();
        // Only Time's slider remains.
        expect(rangeInputs(container).length).toBe(1);
        expect(distanceField()).not.toBeNull();
        expect(timeField()).not.toBeNull();
    });

    it('selecting a mode updates the URL, and loading that URL fresh restores the same mode', () => {
        const first = renderCalc();
        expect(locationSearch()).not.toContain('calc='); // Time is the default, no param needed

        fireEvent.click(modeButton('Pace'));
        expect(paceField()).toBeNull();
        expect(locationSearch()).toContain('calc=pace');
        first.unmount(); // avoid two copies of the calculator mounted at once below

        // Simulate a fresh load of the URL the click above produced.
        renderCalc(['/tools/pace-calculator?calc=pace']);
        expect(paceField()).toBeNull();
        expect(distanceField()).not.toBeNull();
        expect(timeField()).not.toBeNull();
    });

    it('switching modes never clears field values - Pace+Distance survive a switch to Pace mode, which keeps Distance+Time intact', () => {
        renderCalc(); // Time mode
        fireEvent.change(paceField()!, { target: { value: '4:20' } });
        fireEvent.change(distanceField()!, { target: { value: '10' } });

        fireEvent.click(modeButton('Pace'));

        // Distance (never touched by the mode switch) keeps its value; Time (previously the
        // derived field) keeps the value it was last computed to, now editable.
        expect(distanceField()!.value).toBe('10');
        expect(timeField()!.value).toBe('43:20');
        // Pace becomes the new result, shown in the result block rather than as a field.
        expect(paceField()).toBeNull();
        expect(resultValue().textContent).toBe('4:20/km');
    });

    it('mode switch preserves a value just typed into the field about to become derived, when the other two are still blank (PR #2145 review, discussion_r5005660608)', () => {
        renderCalc(); // Time mode (default) - Pace is an editable input here, not yet derived
        fireEvent.change(paceField()!, { target: { value: '5:00' } });
        // Distance and Time are both still blank - there isn't enough data to derive anything.

        fireEvent.click(modeButton('Pace'));

        // Pace becomes the derived/result field; its just-typed value must survive the switch,
        // not be silently wiped by the blank-detection in compute() (the reported bug).
        expect(paceField()).toBeNull();
        expect(resultValue().textContent).toBe('5:00/km');
        expect(distanceField()!.value).toBe('');
        expect(timeField()!.value).toBe('');
    });

    it('a preserved value is not sticky - filling the other two fields afterwards recomputes it fresh', () => {
        renderCalc();
        fireEvent.change(paceField()!, { target: { value: '5:00' } });
        fireEvent.click(modeButton('Pace')); // preserved at 5:00/km per the test above

        fireEvent.change(distanceField()!, { target: { value: '10' } });
        fireEvent.change(timeField()!, { target: { value: '40:00' } });

        // Once Distance and Time both carry real data, Pace must recompute from them (4:00/km),
        // not stay frozen on the value preserved during the mode switch.
        expect(resultValue().textContent).toBe('4:00/km');
    });

    it('mode switch still blanks a derived field that holds no value of its own when the others lack enough data to compute one', () => {
        renderCalc(); // Time mode - Pace and Distance both start blank

        fireEvent.click(modeButton('Distance'));

        // Distance becomes derived while genuinely blank, and Pace/Time are blank too - the
        // preserve-on-switch fix above must not turn this into a stuck/sticky non-blank field.
        expect(distanceField()).toBeNull();
        expect(resultValue().textContent).toBe('—');
    });

    it('in Time mode, changing Pace or Distance updates the result block\'s time value and sentence', () => {
        renderCalc();
        fireEvent.change(paceField()!, { target: { value: '5:00' } });
        fireEvent.change(distanceField()!, { target: { value: '10' } });

        // #2145 follow-up: the result block's time value is now human-readable ("50 min 0 sec"),
        // not the raw colon string - the editable Time field itself is untouched (see the km/mi
        // and Reset tests below, which still assert colon-formatted field values).
        expect(resultValue().textContent).toBe('50 min 0 sec');
        expect(screen.getByText('50 min 0 sec will be your time running 10 km at 5:00/km.')).toBeTruthy();

        fireEvent.change(distanceField()!, { target: { value: '8' } });

        expect(resultValue().textContent).toBe('40 min 0 sec');
        expect(screen.getByText('40 min 0 sec will be your time running 8 km at 5:00/km.')).toBeTruthy();
    });

    it('in Pace mode, the result block shows the pace sentence template', () => {
        renderCalc(['/tools/pace-calculator?calc=pace']);
        fireEvent.change(distanceField()!, { target: { value: '10' } });
        fireEvent.change(timeField()!, { target: { value: '50:00' } });

        expect(resultValue().textContent).toBe('5:00/km');
        expect(screen.getByText('5:00/km is your pace running 10 km in 50 min 0 sec.')).toBeTruthy();
    });

    it('in Distance mode, the result block shows the distance sentence template', () => {
        renderCalc(['/tools/pace-calculator?calc=distance']);
        fireEvent.change(paceField()!, { target: { value: '5:00' } });
        fireEvent.change(timeField()!, { target: { value: '50:00' } });

        expect(resultValue().textContent).toBe('10.00 km');
        expect(screen.getByText('10.00 km is your distance running 50 min 0 sec at 5:00/km.')).toBeTruthy();
    });

    it('each example chip is visible only in the mode matching its blank field', () => {
        renderCalc(); // Time mode - only "What pace for 10K in 50:00?" (Pace mode) is hidden here
        expect(screen.queryByText('Half marathon at 4:20/km — my time?')).toBeTruthy(); // Time mode
        expect(screen.queryByText('What pace for 10K in 50:00?')).toBeNull(); // Pace mode
        expect(screen.queryByText('Distance in 1 hour at 5:30/km?')).toBeNull(); // Distance mode

        fireEvent.click(modeButton('Pace'));
        expect(screen.queryByText('What pace for 10K in 50:00?')).toBeTruthy();
        expect(screen.queryByText('Half marathon at 4:20/km — my time?')).toBeNull();
        expect(screen.queryByText('Distance in 1 hour at 5:30/km?')).toBeNull();

        fireEvent.click(modeButton('Distance'));
        expect(screen.queryByText('Distance in 1 hour at 5:30/km?')).toBeTruthy();
        expect(screen.queryByText('What pace for 10K in 50:00?')).toBeNull();
        expect(screen.queryByText('Half marathon at 4:20/km — my time?')).toBeNull();
    });

    it('clicking an example chip fills the two given fields and leaves the current mode\'s field solved-for', () => {
        renderCalc(['/tools/pace-calculator?calc=pace']);
        fireEvent.click(screen.getByText('What pace for 10K in 50:00?'));

        expect(distanceField()!.value).toBe('10');
        expect(timeField()!.value).toBe('50:00');
        expect(paceField()).toBeNull();
        expect(resultValue().textContent).toBe('5:00/km');
    });

    it('no reference to the old driver-pair internals remains observable via the public API (sanity: component renders and behaves per mode)', () => {
        // The retired identifiers (drivers/touched/everTouched/promoteDriver/derivedCueSx) are a
        // source-level guarantee, not something observable from the rendered DOM - confirmed by
        // reading PaceCalculator.tsx directly. This test just pins down that the replacement
        // mode-based rendering still works end-to-end as a regression guard.
        renderCalc();
        fireEvent.change(paceField()!, { target: { value: '4:00' } });
        fireEvent.change(distanceField()!, { target: { value: '10' } });
        expect(resultValue().textContent).toBe('40 min 0 sec');
    });
});

describe('PaceCalculator result block time formatting (#2145 follow-up)', () => {
    it('shows an hours-and-minutes time under an hour without a leading zero unit', () => {
        renderCalc(['/tools/pace-calculator?calc=pace']);
        fireEvent.change(distanceField()!, { target: { value: '10' } });
        fireEvent.change(timeField()!, { target: { value: '0:30' } });
        // 0:30 (30 sec) solving for pace - the sentence's {{time}} drops the zero "min" unit.
        expect(screen.getByText(/in 30 sec\.$/)).toBeTruthy();
    });

    it('shows hours, minutes and seconds once the total passes an hour', () => {
        renderCalc(['/tools/pace-calculator?calc=pace']);
        fireEvent.change(distanceField()!, { target: { value: '10' } });
        fireEvent.change(timeField()!, { target: { value: '1:22:30' } });
        expect(screen.getByText(/in 1 hr 22 min 30 sec\.$/)).toBeTruthy();
    });
});

describe('PaceCalculator trail picker (#4, PR #2145 follow-up)', () => {
    // #4: the trail picker's own visibility guard (`mode !== 'distance'`) is identical to the
    // Distance field's guard right below it in the JSX - and that field is already covered,
    // passing, in Pace/Time mode by the describe block above. This pins the picker itself down
    // the same way with realistic (non-empty, Published) trail data, since the default test
    // double at the top of this file stubs fetch to resolve empty specifically to avoid mounting
    // it - that emptiness was the actual root cause of #4, not a JSX nesting bug (see PR body).
    const publishedTrails = [
        { name: 'Esja', length: 10000, elevationGain: 780, activityType: 'TrailRunning', status: 'Published' },
    ];
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: () => Promise.resolve(publishedTrails) }));
    });

    it('appears in Pace mode once trail options load', async () => {
        renderCalc(['/tools/pace-calculator?calc=pace']);
        expect(await screen.findByLabelText(/Pick a trail/)).toBeTruthy();
    });

    it('appears in Time mode (the default) once trail options load', async () => {
        renderCalc();
        expect(await screen.findByLabelText(/Pick a trail/)).toBeTruthy();
    });

    it('stays hidden in Distance mode even with trail options loaded', async () => {
        renderCalc(['/tools/pace-calculator?calc=distance']);
        // Give the fetch a tick to resolve before asserting its absence, so this isn't just
        // passing because trailOptions hasn't loaded yet.
        await Promise.resolve();
        expect(screen.queryByLabelText(/Pick a trail/)).toBeNull();
    });
});

describe('PaceCalculator trail selection does not clobber its own Pace (PR #2145 review round 2)', () => {
    // handleTrailSelect computes Pace itself from the trail's *unrounded* distance/elevation,
    // via estimateDurationMinutes() + formatPace() - deliberately more precise than what the
    // mode-change effect (fired by handleTrailSelect's own setMode('pace')) would derive from the
    // *rounded* distance/time strings handleTrailSelect also sets. A length/elevationGain with
    // non-round numbers is required to catch this - round numbers happen not to drift under
    // rounding, which is exactly how this got past review round 1. These are the Tester's live
    // repro values: correct Pace is 6:04/km: the bug (effect clobbering it) produces 6:03/km.
    const trail = {
        name: 'Elevation Test Trail',
        length: 6765.012662928326,
        elevationGain: 300.2442942741982,
        activityType: 'Running',
        status: 'Published',
    };
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: () => Promise.resolve([trail]) }));
    });

    it('keeps the precise Pace handleTrailSelect set, instead of the mode-change effect recomputing it from rounded strings', async () => {
        renderCalc(); // Time mode (default) - the landing path the Tester reproduced on
        const picker = await screen.findByLabelText(/Pick a trail/);

        fireEvent.mouseDown(picker); // opens the listbox with every option (no filter typed yet)
        fireEvent.click(await screen.findByText('Elevation Test Trail'));

        // Selecting the trail switches into Pace mode (Pace becomes the solved-for/result field).
        expect(paceField()).toBeNull();
        expect(resultValue().textContent).toBe('6:04/km');
    });
});

describe('PaceCalculator mode-change effect does not also fire on mount (#2147)', () => {
    // The mode-change effect's `[mode]` dependency array also runs once on mount. Guarded against
    // here: on a fresh load from a shared link, the already-consistent URL-param values must
    // survive untouched, not get silently reformatted by compute() (its Distance branch always
    // applies `.toFixed(2)`, which would turn this URL's "dist=10" into "10.00" if the mount-time
    // run weren't skipped).
    it('does not reformat an already-consistent Distance-mode value loaded from the URL', () => {
        renderCalc(['/tools/pace-calculator?calc=distance&pace=5-00&time=50-00&dist=10']);
        expect(resultValue().textContent).toBe('10 km');
    });

    // PR #2148 review, discussion_r5007697748: the fix above must not skip compute() outright on
    // mount - the ordinary shared-link case gives only the two fields the current mode needs
    // (dist blank here, since mode=distance), and the result block must still show a computed
    // value on load rather than sitting blank until the user edits something.
    it('computes the derived field on mount when only the two given fields are present in the URL', () => {
        renderCalc(['/tools/pace-calculator?calc=distance&pace=5-00&time=50-00']);
        expect(resultValue().textContent).toBe('10.00 km');
    });

    // #2150: distinct from both cases above - all three fields are present (so the blank-check
    // doesn't fire), but dist=999 contradicts what pace+time actually imply (10). Decision: correct
    // it to the derived value on load, same as the missing-field case just above.
    it('corrects an internally-inconsistent Distance-mode value loaded from the URL (#2150)', () => {
        renderCalc(['/tools/pace-calculator?calc=distance&pace=5-00&time=50-00&dist=999']);
        expect(resultValue().textContent).toBe('10.00 km');
    });

    // #2152: the #2150 fix above only exercised isDerivedConsistent()'s `distance` branch - its
    // `pace` and `time` branches (same function, PaceCalculator.tsx:272-287) had no coverage of
    // their own, so a refactor of either could silently stop correcting a mount-time
    // contradiction in Pace/Time mode without any test failing. pace=999 here is non-blank (so
    // the blank-check alone wouldn't trigger a recompute) and contradicts what dist=10/time=50:00
    // actually imply (5:00/km) - only isDerivedConsistent()'s `pace` branch catches that and
    // forces the compute() call that corrects it.
    it('corrects an internally-inconsistent Pace-mode value loaded from the URL (#2152)', () => {
        renderCalc(['/tools/pace-calculator?calc=pace&dist=10&time=50-00&pace=999']);
        expect(resultValue().textContent).toBe('5:00/km');
    });

    // Same as above for the `time` branch: time=999-00 is non-blank and contradicts what
    // pace=5:00/dist=10 actually imply (50:00) - only isDerivedConsistent()'s `time` branch
    // catches that and forces the correcting compute() call.
    it('corrects an internally-inconsistent Time-mode value loaded from the URL (#2152)', () => {
        renderCalc(['/tools/pace-calculator?calc=time&pace=5-00&dist=10&time=999-00']);
        expect(resultValue().textContent).toBe('50 min 0 sec');
    });

    // #2153: dist=0 isn't blank - parseDistance() treats "0" as a real, representable value (see
    // #2112/#2116) - so the blank-check above never fires here either, yet dividing by it is
    // exactly the divide-by-zero case compute()'s own pace branch (PaceCalculator.tsx:249-250)
    // already blanks on a direct edit. isDerivedConsistent()'s pace branch used to early-return
    // true ("nothing to correct") on this same zero, leaving the stale pace=999 from the URL
    // showing on load instead of blank.
    it('blanks a Pace-mode value on load when the URL\'s own dist=0 makes it divide-by-zero (#2153)', () => {
        renderCalc(['/tools/pace-calculator?calc=pace&dist=0&time=50-00&pace=999']);
        expect(resultValue().textContent).toBe('—'); // blanked - em dash, not the stale "999"
    });

    // Symmetric case for the distance branch (PaceCalculator.tsx:255-256): pace=0 is reachable via
    // literal "0:00" (see parseTime()), and time/pace divides by zero the same way time/dist does.
    it('blanks a Distance-mode value on load when the URL\'s own pace=0 makes it divide-by-zero (#2153)', () => {
        renderCalc(['/tools/pace-calculator?calc=distance&pace=0-00&time=50-00&dist=999']);
        expect(resultValue().textContent).toBe('—'); // blanked - em dash, not the stale "999"
    });

    // #2156: the two #2153 tests above only exercise the zero-divisor sub-branches
    // (PaceCalculator.tsx:256/264) via the mount-time isDerivedConsistent() path, never via an
    // actual mode switch - so neither ever calls compute() with preserveIfDerivedHasValue=true,
    // which is the condition those sub-branches are supposed to ignore. These two switch mode
    // instead of loading a URL, with a just-typed, non-blank value already sitting in the
    // about-to-be-derived field - exactly the case preserveIfDerivedHasValue exists to protect
    // elsewhere in compute() (see the mode-switch-preserves-value test above), and exactly what
    // the zero-divisor sub-branches must still blank despite that flag being true.
    it('mode switch to Pace still blanks pace on a zero-distance divisor, ignoring preserveIfDerivedHasValue (#2156)', () => {
        renderCalc(); // Time mode (default) - Pace and Distance are both editable here
        fireEvent.change(paceField()!, { target: { value: '5:00' } }); // non-blank: preserve would protect this if wrongly applied
        fireEvent.change(distanceField()!, { target: { value: '0' } }); // literal zero divisor, not missing data

        fireEvent.click(modeButton('Pace'));

        expect(paceField()).toBeNull();
        expect(resultValue().textContent).toBe('—'); // blanked, not the preserved "5:00"
    });

    it('mode switch to Distance still blanks distance on a zero-pace divisor, ignoring preserveIfDerivedHasValue (#2156)', () => {
        renderCalc(); // Time mode (default) - Pace and Distance are both editable here
        fireEvent.change(paceField()!, { target: { value: '0:00' } }); // literal zero divisor, not missing data
        fireEvent.change(distanceField()!, { target: { value: '10' } }); // non-blank: preserve would protect this if wrongly applied

        fireEvent.click(modeButton('Distance'));

        expect(distanceField()).toBeNull();
        expect(resultValue().textContent).toBe('—'); // blanked, not the preserved "10"
    });
});

describe('PaceCalculator unit toggle and Reset (unchanged behavior, per mode)', () => {
    it('Reset clears field values but keeps the current mode', () => {
        renderCalc(['/tools/pace-calculator?calc=pace']);
        fireEvent.change(distanceField()!, { target: { value: '10' } });
        fireEvent.change(timeField()!, { target: { value: '50:00' } });
        expect(resultValue().textContent).toBe('5:00/km');

        fireEvent.click(screen.getByTitle('Reset'));

        expect(distanceField()!.value).toBe('');
        expect(timeField()!.value).toBe('');
        expect(paceField()).toBeNull(); // still Pace mode - field stays absent
    });

    it('toggling km/mi keeps working in Distance mode, converting Pace directly', () => {
        renderCalc(['/tools/pace-calculator?calc=distance']);
        fireEvent.change(paceField()!, { target: { value: '5:00' } });
        fireEvent.change(timeField()!, { target: { value: '50:00' } });
        expect(resultValue().textContent).toBe('10.00 km');

        fireEvent.click(screen.getByRole('button', { name: 'mi' }));

        // 5:00/km -> 5:00 * 1.60934 ~= 8:03/mi
        expect(paceField()!.value).toBe('8:03');
    });
});

// PR #2151 review (pullrequestreview-6479323386): handleUnitToggle's compute() call above was
// missing preserveIfDerivedHasValue=true, unlike the mode-change effect's own compute() call
// (which has always passed it, since #2144/#2145). Without it, toggling units while sitting in
// the "preserved, incomplete" state from the test above - mode's own field already holds a value
// kept across an earlier mode switch, but the other two fields are still too incomplete for
// compute() to derive anything fresh - blanked that preserved value a second time, on a toggle
// that never touched it.
describe('PaceCalculator unit toggle does not erase a preserved-but-incomplete result (PR #2151 review)', () => {
    it('keeps a value preserved across a mode switch intact after a unit toggle, when the other two fields are still blank', () => {
        renderCalc(); // Time mode (default) - Pace is an editable input here, not yet derived
        fireEvent.change(paceField()!, { target: { value: '5:00' } });
        // Distance and Time are both still blank - switching modes can only preserve Pace, not
        // derive it fresh (same setup as the "mode switch preserves a value..." test above).

        fireEvent.click(modeButton('Pace'));
        expect(resultValue().textContent).toBe('5:00/km'); // preserved, per existing #2144/#2145 behavior

        fireEvent.click(screen.getByRole('button', { name: 'mi' }));

        // Distance/Time are still blank, so there's nothing to convert Pace from - the preserved
        // value must simply survive the toggle unchanged, not get wiped back to blank.
        expect(resultValue().textContent).toBe('5:00/mi');
        expect(distanceField()!.value).toBe('');
        expect(timeField()!.value).toBe('');
    });
});

// #2151 review (discussion_r5032297100): the #2150 fix above (isDerivedConsistent) compares a
// loaded triple's own values against each other, with a tolerance calibrated for a single value's
// own formatTime/formatPace/toFixed(2) rounding. handleUnitToggle used to convert pace and
// distance independently and leave the field `mode` treats as derived untouched (Time mode) or
// also independently hand-rounded (Pace/Distance mode) - either way, two separately-rounded
// converted values can disagree with each other by more than that tolerance even when nothing was
// ever mathematically wrong, so a link shared right after a toggle got its own result silently
// rewritten by the #2150 check on the very next load. Fixed by never hand-rounding the field
// `mode` derives - it's recomputed fresh via compute() instead, so it's consistent by construction.
describe('PaceCalculator unit toggle produces internally-consistent links (#2151)', () => {
    it('does not let a reload "correct" the Time-mode result a km->mi toggle just produced', () => {
        // Marathon distance and a non-round pace are what exposes this: 4:17/km * 42.195 km =
        // 3:00:44. Converting pace and distance to mi independently and rounding each
        // (formatPace to the nearest second, distance via toFixed(2)) gives 6:54/mi and 26.22 mi -
        // which imply 3:00:55, ~11 seconds off from the untouched 3:00:44 that the old code left
        // in place, well past isDerivedConsistent()'s ~1-second tolerance for Time mode.
        renderCalc(['/tools/pace-calculator?calc=time&pace=4-17&dist=42.195']);

        fireEvent.click(screen.getByRole('button', { name: 'mi' }));

        expect(paceField()!.value).toBe('6:54');
        expect(distanceField()!.value).toBe('26.22');
        const resultAfterToggle = resultValue().textContent;

        // Reload: mount a fresh instance from the exact URL the toggle itself just produced (this
        // is what sharing the link right after toggling units, then opening it again, looks like).
        const search = locationSearch();
        cleanup();
        renderCalc([`/tools/pace-calculator${search}`]);

        // The #2150 consistency check must find this triple consistent and leave it alone, not
        // "correct" it to a different value than the toggle itself produced.
        expect(resultValue().textContent).toBe(resultAfterToggle);
    });
});
