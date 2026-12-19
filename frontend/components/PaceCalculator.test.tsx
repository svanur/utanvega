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
    it('clearing Pace then retyping Distance recomputes Pace from Distance+Time, not stuck blank', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '4:20' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('43:20'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        expect(paceField().value).toBe(''); // cleared - nothing recomputes it yet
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
    // must leave the derived field blank - not stuck on the stale value from before the clears.
    it('#2107: clearing both Pace and Distance then retyping only Distance leaves Time blank, not stale', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        fireEvent.change(distanceField(), { target: { value: '' } });
        expect(timeField().value).toBe('50:00'); // clearing a driver alone doesn't recompute

        fireEvent.change(distanceField(), { target: { value: '8' } });

        // Pace is still blank, so Time can't be derived from Pace+Distance yet - it must go
        // blank rather than keep showing the pre-clear "50:00".
        expect(paceField().value).toBe('');
        expect(timeField().value).toBe('');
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
    it('#2109: a driver that is genuinely empty still blanks the derived field (no regression on #2107/#2108)', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '5:00' } });
        fireEvent.change(distanceField(), { target: { value: '10' } });
        expect(timeField().value).toBe('50:00'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        fireEvent.change(distanceField(), { target: { value: '' } });
        fireEvent.change(distanceField(), { target: { value: '8' } });

        expect(paceField().value).toBe('');
        expect(timeField().value).toBe(''); // Pace is genuinely empty - Time still blanks
    });

    // #2110: compute()'s three derived-field branches (time/pace/distance) are structurally
    // identical, but #2107 only regression-tested the time-derived one. This is the
    // distance-derived equivalent: Pace+Distance+Time, driven here by Pace+Time, must clear
    // Distance rather than leave it stuck on its pre-clear value when both drivers are cleared
    // and only one is retyped.
    //
    // Note: the equivalent pace-derived test (clearing Distance+Time, retyping only one, Pace
    // should go blank) was attempted and dropped - Pace never blanks in that scenario. Pace is
    // DRIVER_PRIORITY's stickiest field (priority 0, the lowest), so promoteDriver()'s tie-break
    // can never evict it back into the derived role once it holds a real value; it stays frozen
    // at its last value instead (verified empirically, holds across every clear-order/retype
    // combination). That's the intentional "pace is a given" stickiness the priority list
    // describes, not a bug, so no test is added for it here.
    it('#2110: clearing both Pace and Time then retyping only Time leaves Distance blank, not stale', () => {
        renderCalc();
        fireEvent.change(paceField(), { target: { value: '4:00' } });
        fireEvent.change(timeField(), { target: { value: '40:00' } });
        expect(distanceField().value).toBe('10.00'); // auto-derived, sanity check on the setup

        fireEvent.change(paceField(), { target: { value: '' } });
        fireEvent.change(timeField(), { target: { value: '' } });
        expect(distanceField().value).toBe('10.00'); // clearing a driver alone doesn't recompute

        fireEvent.change(timeField(), { target: { value: '20:00' } });

        // Pace is still blank, so Distance can't be derived from Pace+Time yet - it must go
        // blank rather than keep showing the pre-clear "10.00".
        expect(paceField().value).toBe('');
        expect(distanceField().value).toBe('');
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
    it('#2114: a frozen, never-directly-typed Pace is not silently reused as a driver when Distance and Time are cleared and retyped', () => {
        renderCalc();
        fireEvent.change(distanceField(), { target: { value: '10' } });
        fireEvent.change(timeField(), { target: { value: '50:00' } });
        expect(paceField().value).toBe('5:00'); // auto-derived, never typed directly - sanity check on the setup

        fireEvent.change(distanceField(), { target: { value: '' } });
        fireEvent.change(timeField(), { target: { value: '' } });
        expect(paceField().value).toBe('5:00'); // #2110: stays frozen, does not blank - not what's under test here

        fireEvent.change(timeField(), { target: { value: '20:00' } });

        // Distance must not come back as "4.00" (20:00 / 5:00/km) - the stale, never-touched Pace
        // must not be treated as a real driver just because it's non-blank and lowest-priority.
        expect(distanceField().value).not.toBe('4.00');
        expect(distanceField().value).toBe('');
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
