// @vitest-environment jsdom
//
// #2105: compute() used to decide which field to recompute by checking which of pace/distance/time
// were currently non-null, rather than tracking which field the user had actually just edited. That
// meant moving the Time slider or stepper while Pace+Distance already held values silently
// overwrote Pace instead of deriving Distance. These tests pin down the explicit "driver pair"
// fix (promoteDriver()/compute() in PaceCalculator.tsx) against all five acceptance-criteria
// scenarios from the issue.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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

function renderCalc() {
    const theme = createAppTheme('light');
    return render(
        <MemoryRouter initialEntries={['/tools/pace-calculator']}>
            <ThemeProvider theme={theme}>
                <PaceCalculator />
            </ThemeProvider>
        </MemoryRouter>
    );
}

// TimeSlider renders an MUI <Slider>, whose actual value lives on a visually-hidden
// <input type="range"> (its onChange is what calls handleTimeChange/handlePaceChange) - firing a
// 'change' event on that input is the realistic equivalent of dragging the slider thumb.
function timeSliderRangeInput(container: HTMLElement): HTMLInputElement {
    // Two <Slider>s exist in render order - pace's first, time's second.
    return container.querySelectorAll('input[type="range"]')[1] as HTMLInputElement;
}

const paceField = () => screen.getByLabelText(/^Pace/) as HTMLInputElement;
const distanceField = () => screen.getByLabelText(/^Distance/) as HTMLInputElement;
const timeField = () => screen.getByLabelText('Time') as HTMLInputElement;

describe('PaceCalculator driver-pair recompute (#2105)', () => {
    it('AC1: moving the Time slider recomputes Distance, not Pace, when Pace+Distance already hold values', () => {
        const { container } = renderCalc();
        fireEvent.change(paceField(), { target: { value: '4:20' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('43:20'); // auto-derived, sanity check on the setup

        fireEvent.change(timeSliderRangeInput(container), { target: { value: '3000' } }); // -> "50:00"

        expect(paceField().value).toBe('4:20'); // untouched
        expect(timeField().value).toBe('50:00');
        expect(distanceField().value).not.toBe('10'); // recomputed, not Pace
    });

    it('AC2: clicking the Time stepper arrow recomputes Distance too, not just the slider', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '4:20' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });

        fireEvent.click(screen.getByTestId('time-step-up'));

        expect(paceField().value).toBe('4:20'); // untouched
        expect(distanceField().value).not.toBe('10'); // recomputed, not Pace
    });

    it('AC3: editing Pace directly recomputes Time and leaves Distance unchanged, when Distance+Time already hold values', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '10' } });
        fireEvent.change(timeField(), { target: { value: '1:00:00' } });

        fireEvent.change(paceField(), { target: { value: '4:00' } });

        expect(distanceField().value).toBe('10'); // untouched
        expect(timeField().value).not.toBe('1:00:00'); // recomputed, not Distance
    });

    it('AC4: editing Distance directly recomputes Time (existing behavior, unregressed), when Pace+Time already hold values', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:30' } });
        fireEvent.change(timeField(), { target: { value: '1:00:00' } });

        fireEvent.change(distanceField(), { target: { value: '12' } });

        expect(paceField().value).toBe('5:30'); // untouched
        expect(timeField().value).not.toBe('1:00:00'); // recomputed
    });

    it('AC5: after Reset, the driver pair behaves as on a fresh load - no leftover driver state from before the reset', () => {
        renderCalc();
        // Reach the exact same end state as AC3 above (all three fields directly edited, Pace
        // last), then reset.
        fireEvent.change(distanceField(), { target: { value: '10' } });
        fireEvent.change(timeField(), { target: { value: '1:00:00' } });
        fireEvent.change(paceField(), { target: { value: '4:00' } });

        fireEvent.click(screen.getByTitle('Reset'));
        expect(paceField().value).toBe('');
        expect(distanceField().value).toBe('');
        expect(timeField().value).toBe('');

        // Same two edits a truly-fresh mount would receive: Distance then Time, Pace never
        // touched directly. On a fresh load this auto-derives Pace (10km in 1h = 6:00/km) - if
        // Reset left the old driver pair/touched bookkeeping behind, Pace would stay empty
        // instead, because the leftover state would try to derive Distance (already filled)
        // from an empty Pace instead of deriving Pace from Distance+Time.
        fireEvent.change(distanceField(), { target: { value: '10' } });
        fireEvent.change(timeField(), { target: { value: '1:00:00' } });

        expect(paceField().value).toBe('6:00');
    });

    // #2106 review (round 1): touched[field] only ever latched to true, never back to false when
    // the field was cleared - so a blanked Pace kept outranking real-valued Time in
    // promoteDriver()'s tie-break, permanently blocking recompute on the next edit.
    //
    // #2135 update: clearing Pace here promotes it straight into the derived slot (Distance+Time
    // become the driver pair), and compute() now always runs on that derived slot - so Pace no
    // longer sits blank even momentarily; it immediately recomputes back from Distance+Time (which
    // is still "4:20", since neither of them changed). That's the #2135 fix working as intended,
    // not a regression of this test's original point, which is the *next* step below: retyping
    // Distance still re-derives Pace correctly rather than staying stuck.
    it('clearing Pace then retyping Distance recomputes Pace from Distance+Time, not stuck blank', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '4:20' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('43:20'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        // #2135: immediately recomputed from Distance+Time rather than left blank.
        expect(paceField().value).toBe('4:20');
        expect(timeField().value).toBe('43:20'); // untouched by the clear itself

        fireEvent.change(distanceField(), { target: { value: '12' } });

        // Distance+Time are the real inputs now (Time was never cleared) - Pace re-derives from
        // them, matching pre-fix behavior. Before the touched-reset fix, Pace stayed permanently
        // blank here and nothing recomputed at all.
        expect(paceField().value).toBe('3:37');
        expect(timeField().value).toBe('43:20'); // still a real input, not derived
    });

    // #2107 (PR #2106 round-2 review): compute()'s bothInputsNonNull guard silently no-opped
    // when only one of the two required inputs was present, leaving the derived field showing
    // its pre-clear value. Clearing both drivers one at a time, then retyping only one of them,
    // used to leave the derived field blank rather than stuck on the stale value from before the
    // clears.
    //
    // #2135 superseded this scenario's premise: each clear below now promotes the cleared field
    // straight into the derived slot and immediately recomputes it from the *other* two fields -
    // which, at the moment of either individual clear, both still hold their original valid
    // values. So neither Pace nor Distance ever actually goes blank here; each self-heals back to
    // its pre-clear value in the same render. Genuinely reaching a blank derived field still
    // requires *both* other fields to be blank at once (see the "#2109: a driver that is
    // genuinely empty..." test below for that case, via Reset).
    it('#2107/#2135: clearing Pace then Distance one at a time self-heals each back immediately, since the other two fields stay valid throughout', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        expect(paceField().value).toBe('5:00'); // #2135: self-heals from Distance+Time immediately
        expect(timeField().value).toBe('50:00');

        fireEvent.change(distanceField(), { target: { value: '' } });
        expect(distanceField().value).toBe('10.00'); // #2135: self-heals from Pace+Time immediately
        expect(timeField().value).toBe('50:00'); // still untouched - it's not the derived field here

        fireEvent.change(distanceField(), { target: { value: '8' } });

        // Distance is now a real, directly-retyped input again - Time re-derives from Pace+Distance.
        expect(paceField().value).toBe('5:00');
        expect(timeField().value).toBe('40:00');
    });

    // #2109: #2108's fix for #2107 blanked the derived field on *any* parseTime/parseDecimal
    // failure of either driver, not specifically on "driver is empty" - so a driver holding a
    // transiently-unparseable non-empty string (mid-keystroke) flashed the other, untouched
    // field blank too. Note: a literal lone ":" actually parses to 0 (Number('') === 0), so this
    // uses "1:2:3:4" - four ':'-separated segments fall through every branch in parseTime() and
    // return null - as a non-blank value parseTime() genuinely can't parse, standing in for the
    // issue's mid-edit example.
    it('#2109: a driver holding a non-empty but transiently-unparseable value does not blank the other, untouched derived field', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '1:2:3:4' } }); // non-blank, unparseable

        expect(distanceField().value).toBe('10'); // untouched
        expect(timeField().value).toBe('50:00'); // not blanked - Distance is still untouched and valid
    });

    // #2109 regression guard: the already-merged #2107/#2108 fix (genuinely empty driver blanks
    // the derived field) must still hold after the above change.
    //
    // #2135: the original clear-both-drivers-then-retype-one setup here no longer reaches a
    // genuinely-blank state at all - each individual clear now self-heals immediately instead
    // (see the "#2107/#2135" test above), since the *other* two fields are still valid at the
    // moment of each clear. compute()'s own blank-guard (the thing this test actually exercises)
    // is untouched by #2135, so this now demonstrates it via a fresh load instead: typing Distance
    // alone, with Pace never touched, still leaves Time (derived) blank.
    it('#2109: a driver that is genuinely empty still blanks the derived field (no regression on #2107/#2108)', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '8' } });

        expect(paceField().value).toBe(''); // never touched
        expect(timeField().value).toBe(''); // Pace is genuinely empty - Time still blanks
    });

    // #2110: compute()'s three derived-field branches (time/pace/distance) are structurally
    // identical, but #2107 only regression-tested the time-derived one. This is the
    // distance-derived equivalent: Pace+Distance+Time, driven here by Pace+Time, used to clear
    // Distance rather than leave it stuck on its pre-clear value when both drivers were cleared
    // and only one retyped.
    //
    // #2135 superseded this scenario's premise too, the same way it did "#2107/#2135" above:
    // clearing Pace, then Time, each self-heals back to its pre-clear value immediately (the
    // other two fields are still valid at the moment of each individual clear), so Distance never
    // actually goes blank partway through. This now documents that self-heal chain end-to-end
    // instead, with the final retype still landing on the mathematically-correct value.
    //
    // Note: the equivalent pace-derived test (clearing Distance+Time, retyping only one, Pace
    // should go blank) was attempted and dropped - Pace never blanks in that scenario. Pace is
    // DRIVER_PRIORITY's stickiest field (priority 0, the lowest), so promoteDriver()'s tie-break
    // can never evict it back into the derived role once it holds a real value; it stays frozen
    // at its last value instead (verified empirically, holds across every clear-order/retype
    // combination). That's the intentional "pace is a given" stickiness the priority list
    // describes, not a bug, so no test is added for it here.
    it('#2110/#2135: clearing both Pace and Time then retyping only Time self-heals each clear, then recomputes Distance correctly', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '4:00' } });
        fireEvent.change(timeField(), { target: { value: '40:00' } });
        expect(distanceField().value).toBe('10.00'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        expect(paceField().value).toBe('4:00'); // #2135: self-heals from Distance+Time immediately
        fireEvent.change(timeField(), { target: { value: '' } });
        expect(timeField().value).toBe('40:00'); // #2135: self-heals from Pace+Distance immediately
        expect(distanceField().value).toBe('10.00'); // never the derived field in either clear above

        fireEvent.change(timeField(), { target: { value: '20:00' } });

        // Time is now a real, directly-retyped input again - Distance re-derives from Pace+Time.
        expect(paceField().value).toBe('4:00');
        expect(distanceField().value).toBe('5.00');
    });

    // #2112: compute()'s dist computation used `parseDecimal(x) || null`, which collapses a
    // literal "0" distance to null because 0 is falsy - indistinguishable from an absent/
    // unparseable value. That blanked Time even though Distance "0" and Pace are both genuinely
    // present.
    it('#2112: a literal "0" distance is treated as present, not absent', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '0' } });
        fireEvent.change(paceField(), { target: { value: '5:00' } });

        expect(timeField().value).toBe('0:00');
    });

    // #2112 follow-up: once dist === 0 survives parseDistance() as non-null, the 'pace' branch's
    // `time / dist` divides by zero instead of blanking - must stay blank, not "Infinity:NaN"/
    // "NaN:NaN".
    it('#2112: Distance "0" with Time entered leaves Pace blank, not a divide-by-zero artifact', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '0' } });
        fireEvent.change(timeField(), { target: { value: '30:00' } }); // promotes Distance+Time to drivers, Pace derived

        expect(paceField().value).toBe('');
    });

    // #2117 (PR #2115 round-2 review): symmetric to the dist === 0 guard above - a literal "0:00"
    // Pace survives parseTime() as non-null too, so the 'distance' branch's `time / pace` divides
    // by zero the same way the 'pace' branch's `time / dist` does. Must stay blank, not
    // "Infinity.00"/"NaN.00".
    it('#2117: Pace "0:00" with Time entered leaves Distance blank, not a divide-by-zero artifact', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '0:00' } });
        fireEvent.change(timeField(), { target: { value: '30:00' } }); // promotes Pace+Time to drivers, Distance derived

        expect(distanceField().value).toBe('');
    });

    // #2114 (PR #2113 round-1 review): touched[field] only ever updates for the field being
    // edited/cleared itself - when a driver is cleared, promote()'s isBlank branch hands its slot
    // back to whatever was currently derived (here, Pace - frozen at a value it was never directly
    // typed into, per #2110) without re-examining that field at all. Pace (touched: false the whole
    // time, same as Distance right after being cleared) then wins promoteDriver()'s tie-break purely
    // on DRIVER_PRIORITY, silently re-entering the driver pair and feeding its stale value into
    // Distance - even though Distance+Time are the only fields the user has actually touched in
    // this entire sequence.
    //
    // #2135 reopened this exact bug via a slightly different route: its "always compute(derived,
    // ...) after promote()" fix means clearing Distance then Time, one at a time, now self-heals
    // *each* of them back to a valid value immediately (same mechanism as the "#2110/#2135" test
    // above) - but self-healing a field's value doesn't re-mark it `touched`, since `touched` is
    // only ever set inside promote(), before compute() runs. So by the time Time is retyped,
    // promoteDriver() sees Pace and Distance as equally untouched *and* equally non-blank again.
    //
    // #2137 fix: `touched` ties no longer fall straight to DRIVER_PRIORITY in that case.
    // `everTouched` - a one-way latch, true forever once a field has held a genuine, directly-typed
    // value - breaks the tie instead: Distance was typed directly at setup below (everTouched:
    // true), Pace never was (everTouched: false, same as before #2135 ever existed). So Pace, not
    // Distance, gets evicted - Distance keeps its self-healed value untouched, and Pace correctly
    // re-derives from Distance+Time instead of silently feeding its stale self into Distance.
    it('#2114/#2135/#2137: a frozen, never-directly-typed Pace is NOT reintroduced as a driver via a clear/self-heal/retype chain', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '10' } });
        fireEvent.change(timeField(), { target: { value: '50:00' } });
        expect(paceField().value).toBe('5:00'); // auto-derived, never typed directly - sanity check on the setup

        fireEvent.change(distanceField(), { target: { value: '' } });
        expect(distanceField().value).toBe('10.00'); // #2135: self-heals from Pace+Time immediately
        fireEvent.change(timeField(), { target: { value: '' } });
        expect(timeField().value).toBe('50:00'); // #2135: self-heals from Pace+Distance immediately
        expect(paceField().value).toBe('5:00'); // #2110: stays frozen, does not blank - not what's under test here

        fireEvent.change(timeField(), { target: { value: '20:00' } });

        // #2137: Distance is never-typed Pace's silent victim no longer - Distance (genuinely
        // typed at setup) stays on its self-healed value, and Pace (never genuinely typed) is the
        // one evicted back into the derived slot, correctly re-deriving from Distance+Time.
        expect(distanceField().value).toBe('10.00');
        expect(paceField().value).toBe('2:00'); // 20:00 / 10.00km
    });

    // #2116: handleUnitToggle used `if (dist)` on a value already produced by parseDistance() -
    // collapsing a literal 0 distance back to "skip the conversion", the same truthy-check bug
    // #2112 fixed in compute() itself. Distance "0" must still go through setDistanceStr() when
    // the unit toggles, even though the converted value is also "0".
    it('#2116: toggling km/mi with Distance "0" and Pace filled still updates the Distance field', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '0' } });
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        expect(distanceField().value).toBe('0');

        fireEvent.click(screen.getByRole('button', { name: 'mi' }));

        // 0 / MI_TO_KM still formats to "0.00" - the point is setDistanceStr ran at all, not that
        // the number changed.
        expect(distanceField().value).toBe('0.00');
    });

    // #2116: trailAdjusted's guard `if (!flatTime || !dist) return null` collapsed Distance "0"
    // to "absent" too, so Time+Distance "0" never showed a trail-adjusted result - and a naive
    // fix of just loosening the guard to `dist === null` would divide adjustedTime by 0 at
    // `adjustedTime / dist`. Confirms neither the throw nor the Infinity/NaN artifact happens.
    it('#2116: Distance "0" with Time and elevation gain filled does not throw or render Infinity/NaN', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '0' } });
        fireEvent.change(timeField(), { target: { value: '30:00' } }); // promotes Distance+Time to drivers

        fireEvent.click(screen.getByText('Trail Adjustments')); // expand the trail-adjustments panel
        fireEvent.change(screen.getByLabelText(/^Elevation Gain/), { target: { value: '500' } });

        expect(screen.queryByText(/Infinity/)).toBeNull();
        expect(screen.queryByText(/NaN/)).toBeNull();
        // dist === 0 bails out before the adjusted-result box renders at all.
        expect(screen.queryByText(/Adjusted (Time|Pace)/)).toBeNull();
    });
});

// #2135: clearing a field used to leave it permanently blank even when the other two fields still
// held valid values, because the handlers only ever called compute() for the field they were
// *not* editing - but clearing promotes the cleared field straight into the derived slot (see
// derivedFieldOf()/promote()), so that guard skipped the one case it needed to run. These tests
// pin down the three "clear one of three valid fields" acceptance scenarios directly, plus the
// "calculated" visual cue that now marks whichever field is derived.
describe('PaceCalculator recompute-on-clear and "calculated" cue (#2135)', () => {
    // `.MuiOutlinedInput-root`'s background is the cue's tint; the label's fontWeight is the bold
    // cue. Both are theme-token driven (action.selected / typography.fontWeightBold), so they're
    // readable via getComputedStyle without asserting a specific color.
    function cueFor(container: HTMLElement, field: 'pace' | 'distance' | 'time') {
        const root = container.querySelector(`[data-testid="field-${field}"] .MuiOutlinedInput-root`)!;
        const label = container.querySelector(`[data-testid="field-${field}"] label`)!;
        return {
            tinted: getComputedStyle(root).backgroundColor !== 'rgba(0, 0, 0, 0)',
            bold: getComputedStyle(label).fontWeight === '700',
        };
    }

    it('AC1: clearing Distance (Pace+Distance+Time all valid) immediately recomputes Distance from Pace+Time', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // sanity check: all three valid

        fireEvent.change(distanceField(), { target: { value: '' } });

        expect(distanceField().value).toBe('10.00'); // recomputed from Pace+Time, not left blank
    });

    it('AC2: clearing Pace (Pace+Distance+Time all valid) immediately recomputes Pace from Distance+Time', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // sanity check: all three valid

        fireEvent.change(paceField(), { target: { value: '' } });

        expect(paceField().value).toBe('5:00'); // recomputed from Distance+Time, not left blank
    });

    it('AC3: clearing Time (Pace+Distance+Time all valid) immediately recomputes Time from Pace+Distance', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // sanity check: all three valid

        fireEvent.change(timeField(), { target: { value: '' } });

        expect(timeField().value).toBe('50:00'); // recomputed from Pace+Distance, not left blank
    });

    it('AC4 (unregressed): with only one field holding a value, editing it still leaves the derived field blank', () => {
        renderCalc();

        // Fresh load: Distance is the only field touched - Pace is never typed, Time is derived.
        fireEvent.change(distanceField(), { target: { value: '10' } });

        expect(paceField().value).toBe(''); // never touched, stays blank
        expect(timeField().value).toBe(''); // derived, but Pace is blank so compute() can't resolve it
    });

    it('AC5: on initial render, exactly one field (Time, the non-driver default) shows the calculated cue', () => {
        const { container } = renderCalc();

        expect(cueFor(container, 'pace')).toEqual({ tinted: false, bold: false });
        expect(cueFor(container, 'distance')).toEqual({ tinted: false, bold: false });
        expect(cueFor(container, 'time')).toEqual({ tinted: true, bold: true });
    });

    it('AC5: after typing Pace+Distance directly, the cue moves to Time (still the derived field)', () => {
        const { container } = renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });

        expect(cueFor(container, 'time')).toEqual({ tinted: true, bold: true });
        expect(cueFor(container, 'pace')).toEqual({ tinted: false, bold: false });
        expect(cueFor(container, 'distance')).toEqual({ tinted: false, bold: false });
    });

    it('AC5: after a preset click promotes Distance into the driver pair, the cue follows the new derived field (Time)', () => {
        const { container } = renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(timeField(), { target: { value: '1:00:00' } }); // drivers become [pace, time], Distance derived

        expect(cueFor(container, 'distance')).toEqual({ tinted: true, bold: true });

        fireEvent.click(screen.getByText('10K')); // preset promotes Distance back into the driver pair

        expect(cueFor(container, 'time')).toEqual({ tinted: true, bold: true });
        expect(cueFor(container, 'pace')).toEqual({ tinted: false, bold: false });
        expect(cueFor(container, 'distance')).toEqual({ tinted: false, bold: false });
    });

    it('AC5: after clearing Pace (self-healing it back into the driver pair), the cue stays on Pace', () => {
        const { container } = renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        fireEvent.change(paceField(), { target: { value: '' } }); // demotes Pace into the derived slot

        expect(cueFor(container, 'pace')).toEqual({ tinted: true, bold: true });
        expect(cueFor(container, 'distance')).toEqual({ tinted: false, bold: false });
        expect(cueFor(container, 'time')).toEqual({ tinted: false, bold: false });
    });

    it('dark mode: the cue still renders using theme tokens only, no hardcoded color', () => {
        const theme = createAppTheme('dark');
        const { container } = render(
            <MemoryRouter initialEntries={['/tools/pace-calculator']}>
                <ThemeProvider theme={theme}>
                    <PaceCalculator />
                </ThemeProvider>
            </MemoryRouter>
        );

        // Same token-driven assertions as the light-mode AC5 test above - action.selected and
        // typography.fontWeightBold both resolve to dark-mode-appropriate values automatically
        // via the ThemeProvider, with no color literals in PaceCalculator.tsx itself (see source).
        expect(cueFor(container, 'time')).toEqual({ tinted: true, bold: true });
        expect(cueFor(container, 'pace')).toEqual({ tinted: false, bold: false });
        expect(cueFor(container, 'distance')).toEqual({ tinted: false, bold: false });
    });
});
