// @vitest-environment jsdom
//
// #1937: SwipeableCard (SwipeableCard.tsx:126-153) only mounts leftActions/rightActions into the
// DOM once showLeftPanel/showRightPanel go true, which only happens via handleTouchMove/
// handleTouchEnd (lines 59-114) moving offsetX/revealed past LEFT_THRESHOLD/RIGHT_THRESHOLD (60px,
// lines 15-16). No prior test file exercised that at all — this backfills it with jsdom's
// TouchEvent-shaped fireEvent helpers, driven against the `swipeable-card-surface` test id on the
// sliding Box (the only element carrying the touch handlers).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import SwipeableCard from './SwipeableCard';

// vitest.config.ts doesn't set `globals: true`, so @testing-library/react's automatic
// afterEach(cleanup) registration never fires — without this, a later test's screen queries could
// match leftover DOM nodes still mounted from an earlier test in this file. Mirrors
// ClimateCard.test.tsx:22.
afterEach(cleanup);

describe('SwipeableCard left-swipe reveal (#1937)', () => {
    it('does not mount leftActions until the card is swiped', () => {
        render(
            <SwipeableCard leftActions={<div>Left Actions Content</div>}>
                <div>Card Content</div>
            </SwipeableCard>
        );

        expect(screen.queryByText('Left Actions Content')).toBeNull();
    });

    it('mounts leftActions into the DOM after a left swipe past LEFT_THRESHOLD (60px)', () => {
        render(
            <SwipeableCard leftActions={<div>Left Actions Content</div>}>
                <div>Card Content</div>
            </SwipeableCard>
        );

        const surface = screen.getByTestId('swipeable-card-surface');
        fireEvent.touchStart(surface, { touches: [{ clientX: 200, clientY: 0 }] });
        // deltaX = 130 - 200 = -70, past the 60px LEFT_THRESHOLD.
        fireEvent.touchMove(surface, { touches: [{ clientX: 130, clientY: 0 }] });
        fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 130, clientY: 0 }] });

        expect(screen.getByText('Left Actions Content')).not.toBeNull();
    });

    it('snaps back without mounting leftActions when the swipe stays under LEFT_THRESHOLD', () => {
        render(
            <SwipeableCard leftActions={<div>Left Actions Content</div>}>
                <div>Card Content</div>
            </SwipeableCard>
        );

        const surface = screen.getByTestId('swipeable-card-surface');
        fireEvent.touchStart(surface, { touches: [{ clientX: 200, clientY: 0 }] });
        // deltaX = 170 - 200 = -30, under the 60px LEFT_THRESHOLD.
        fireEvent.touchMove(surface, { touches: [{ clientX: 170, clientY: 0 }] });
        fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 170, clientY: 0 }] });

        expect(screen.queryByText('Left Actions Content')).toBeNull();
    });
});

describe('SwipeableCard right-swipe reveal (#1937)', () => {
    it('mounts rightActions into the DOM while swiping right past RIGHT_THRESHOLD (60px)', () => {
        const onSwipeRight = vi.fn();
        render(
            <SwipeableCard rightActions={<div>Right Actions Content</div>} onSwipeRight={onSwipeRight}>
                <div>Card Content</div>
            </SwipeableCard>
        );

        expect(screen.queryByText('Right Actions Content')).toBeNull();

        const surface = screen.getByTestId('swipeable-card-surface');
        fireEvent.touchStart(surface, { touches: [{ clientX: 0, clientY: 0 }] });
        // deltaX = 70 - 0 = 70, past the 60px RIGHT_THRESHOLD; showRightPanel is offsetX > 0, so
        // the panel is already mounted mid-gesture, before touchEnd commits or cancels the swipe.
        fireEvent.touchMove(surface, { touches: [{ clientX: 70, clientY: 0 }] });

        expect(screen.getByText('Right Actions Content')).not.toBeNull();

        // Unlike the left-swipe reveal, a committed right swipe fires onSwipeRight once and then
        // snaps back to offsetX 0 (SwipeableCard.tsx:108-110) rather than staying revealed — it's
        // a momentary action gesture (e.g. RacesPage's favorite toggle), not a persistent panel.
        fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 70, clientY: 0 }] });
        expect(onSwipeRight).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Right Actions Content')).toBeNull();
    });
});
