// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import EventFormCard from './EventFormCard';
import type { EventDetailDto, EventEditionDto } from '../../hooks/useEvents';
import type { TagDto } from '../../hooks/useTags';

// #1950: EventFormCard -> useTranslate -> api.ts -> supabase.ts, and supabase.ts calls
// requireEnv('VITE_SUPABASE_URL') at module-evaluation time — in a clean checkout with no
// .env.local this throws before a single test runs, even though no test below exercises
// translation. Same fix as RaceFormCard.test.tsx/useEvents.test.ts: mock the module one level up
// so the chain never reaches supabase.ts. EventFormCard also pulls in useLocations/useOrganizers/
// useTags, all built on useQuery, so every GET below needs an answer too, not just the tags one.
const TAGS: TagDto[] = [
  { id: 'tag-1', name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000', trailCount: 0, eventCount: 0 },
  { id: 'tag-2', name: 'Night', nameEn: null, slug: 'night', color: '#0000ff', trailCount: 0, eventCount: 0 },
];

const putBodies: Record<string, unknown>[] = [];

vi.mock('../../hooks/api', () => ({
  apiFetch: vi.fn((endpoint: string, options?: { method?: string; body?: string }) => {
    const method = options?.method ?? 'GET';
    if (method === 'GET' && endpoint === '/api/v1/admin/tags') {
      return Promise.resolve(TAGS);
    }
    if (method === 'PUT' && /^\/api\/v1\/admin\/events\//.test(endpoint)) {
      if (typeof options?.body === 'string') {
        putBodies.push(JSON.parse(options.body) as Record<string, unknown>);
      }
      return Promise.resolve({});
    }
    // useLocations/useOrganizers (and anything else unmatched) — neither varies across these
    // tests, so the same empty-list fallback as RaceFormCard.test.tsx/EventDetailPage.test.tsx
    // covers them.
    return Promise.resolve([]);
  }),
}));

// #1628-style minimal EventDetailDto fixture — only `tags` varies between tests below,
// everything else is filler to satisfy the type.
function buildEvent(overrides: Partial<EventDetailDto> = {}): EventDetailDto {
  return {
    id: 'event-1',
    name: 'Test Trail Race',
    nameEn: null,
    slug: 'test-trail-race',
    description: null,
    descriptionEn: null,
    type: 'Race',
    activityType: 'TrailRunning',
    status: 'Active',
    organizerName: null,
    organizerNameEn: null,
    organizerWebsite: null,
    organizerId: null,
    organizerSlug: null,
    alertMessage: null,
    alertMessageEn: null,
    alertSeverity: null,
    locationId: null,
    locationName: null,
    locationType: null,
    scheduleRule: null,
    socialLinks: null,
    nextEditionDate: null,
    daysUntil: null,
    editionCount: 0,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: null,
    seriesRaces: null,
    gpxPointLat: null,
    gpxPointLng: null,
    isMountainRace: false,
    terrainType: null,
    hasFutureEdition: false,
    endDisplayDate: null,
    translationHashes: {},
    editionStatus: null,
    editionEffectiveCancelled: false,
    anyEditionNeedsReview: false,
    anyEditionUnconfirmed: false,
    upcomingDates: [],
    editions: [],
    tags: [],
    ...overrides,
  };
}

// Minimal EventEditionDto fixture, same shape as EventSocialCardDialog.test.tsx's own
// buildEdition — only used here to feed EventSocialCardDialog (via EventFormCard's `event` prop)
// an edition with a gallery photo, so #2057's wiring test has event-specific data to assert on.
function buildEdition(overrides: Partial<EventEditionDto> = {}): EventEditionDto {
  return {
    id: 'edition-1',
    eventId: 'event-1',
    year: 2026,
    date: '2026-06-01',
    endDate: null,
    title: null,
    titleEn: null,
    registrationUrl: null,
    resultsUrl: null,
    notes: null,
    notesEn: null,
    registrationStatus: 'Open',
    registrationOpens: null,
    registrationCloses: null,
    trailId: null,
    trailName: null,
    trailSlug: null,
    races: [],
    galleries: [],
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: null,
    status: 'Confirmed',
    effectiveCancelled: false,
    needsReview: false,
    ...overrides,
  };
}

function renderEventFormCard(event: EventDetailDto, onUpdateEvent = vi.fn().mockResolvedValue(undefined)) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <LocalizationProvider dateAdapter={AdapterDayjs}>
        <EventFormCard
          event={event}
          onClose={() => {}}
          onSaved={() => {}}
          onNotify={() => {}}
          onUpdateEvent={onUpdateEvent}
        />
      </LocalizationProvider>
    </QueryClientProvider>,
  );
  return { ...utils, onUpdateEvent };
}

function getTagsInput() {
  return screen.getByLabelText('Tags') as HTMLInputElement;
}

// EventFormCard renders its "Save event" button twice (a header action row and a footer one,
// both wired to the same handleSave) — getAllByRole/[0] rather than getByRole, which only ever
// expects one match.
function getSaveButton() {
  return screen.getAllByRole('button', { name: 'Save event' })[0] as HTMLButtonElement;
}

// Opens the Tags Autocomplete's listbox — same open-via-mousedown pattern as
// EventDetailPage.test.tsx's chooseMenuOption, adapted for Autocomplete (whose listbox has
// role="listbox" with role="option" children, not MUI Select's role="listbox"/MenuItem).
//
// Deliberately NOT RTL's `waitFor` (its MutationObserver-driven retry): wrapping a DOM-mutating
// fireEvent inside waitFor's own observer callback reproduced an outright hang here, not just
// flakiness — opening the Autocomplete's Popper under jsdom triggers further DOM mutations of its
// own (position/attribute updates), which re-invokes the observer's callback mid-mousedown, and
// that reentrant cycle never let the outer promise's resolution actually settle. A plain bounded
// loop with a real setTimeout yield between attempts sidesteps the observer entirely while still
// giving allTags (a mocked-async useTags() fetch that may not have resolved at the first attempt)
// room to load — with zero options, MUI renders a role="presentation" "no options" box instead of
// a role="listbox", so the loop keeps retrying until the real one appears.
//
// The `aria-expanded` guard is also load-bearing, not cosmetic: MUI's Autocomplete input mousedown
// handler toggles open state whenever inputValue is '' (true here, since nothing is ever typed
// into this search box) *regardless* of current open state — mousedown-ing on every attempt would
// flip it open/closed/open/closed and could land on "closed" right as the loop gives up. Only
// mousedown-ing while actually closed avoids that oscillation.
async function openTagsDropdown() {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (getTagsInput().getAttribute('aria-expanded') !== 'true') {
      fireEvent.mouseDown(getTagsInput());
    }
    await new Promise(resolve => setTimeout(resolve, 20));
    if (screen.queryByRole('listbox')) return;
  }
  throw new Error('Tags dropdown never opened with its options loaded');
}

async function chooseTagOption(optionText: string) {
  await openTagsDropdown();
  const listbox = screen.getByRole('listbox');
  fireEvent.click(within(listbox).getByText(optionText));
}

describe('EventFormCard — Tags Autocomplete (#1950)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    putBodies.length = 0;
  });

  it('renders a Tags field with the same multi-select Autocomplete as the trail form', async () => {
    renderEventFormCard(buildEvent());

    await waitFor(() => expect(getTagsInput()).not.toBeNull());

    // disableCloseOnSelect's checkbox-per-option behavior and the colour-dot renderOption are
    // only reachable once the listbox is open — opening it proves both the search input and the
    // full allTags option list (loaded via useTags) are wired, not just a static label.
    await openTagsDropdown();
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getByText('Mountain')).not.toBeNull();
    expect(within(listbox).getByText('Night')).not.toBeNull();
  });

  it('pre-selects an event\'s existing tags once the tag list loads', async () => {
    renderEventFormCard(buildEvent({
      tags: [{ name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000' }],
    }));

    // buildForm resolves event.tags (no id of its own) against useTags()'s list by slug — this
    // waits out that async settle rather than asserting on the brief pre-load render.
    await waitFor(() => {
      expect(screen.getByText('Mountain')).not.toBeNull();
    });
    // Only the pre-selected tag renders as a Chip, not every tag in allTags.
    expect(screen.queryByText('Night')).toBeNull();
  });

  it('adding a tag and saving sends a tagIds payload matching the selection exactly', async () => {
    const { onUpdateEvent } = renderEventFormCard(buildEvent({
      tags: [{ name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000' }],
    }));

    await waitFor(() => expect(screen.getByText('Mountain')).not.toBeNull());

    await chooseTagOption('Night');

    fireEvent.click(getSaveButton());

    await waitFor(() => expect(onUpdateEvent).toHaveBeenCalled());
    const [, input] = onUpdateEvent.mock.calls[0] as [string, { tagIds?: string[] }];
    expect(input.tagIds).toEqual(expect.arrayContaining(['tag-1', 'tag-2']));
    expect(input.tagIds).toHaveLength(2);
  });

  it('removing a tag and saving sends a tagIds payload that no longer includes it', async () => {
    const { onUpdateEvent } = renderEventFormCard(buildEvent({
      tags: [
        { name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000' },
        { name: 'Night', nameEn: null, slug: 'night', color: '#0000ff' },
      ],
    }));

    await waitFor(() => expect(screen.getByText('Mountain')).not.toBeNull());
    await waitFor(() => expect(screen.getByText('Night')).not.toBeNull());

    // Deselecting via the open listbox (clicking an already-selected option toggles it off) —
    // mirrors chooseTagOption's open-then-click, same as re-clicking a checked checkbox option.
    await chooseTagOption('Night');

    fireEvent.click(getSaveButton());

    await waitFor(() => expect(onUpdateEvent).toHaveBeenCalled());
    const [, input] = onUpdateEvent.mock.calls[0] as [string, { tagIds?: string[] }];
    expect(input.tagIds).toEqual(['tag-1']);
  });

  it('saving with no change to Tags still sends the full current set, never an empty/omitted tagIds (regression)', async () => {
    const { onUpdateEvent } = renderEventFormCard(buildEvent({
      tags: [{ name: 'Mountain', nameEn: null, slug: 'mountain', color: '#ff0000' }],
    }));

    await waitFor(() => expect(screen.getByText('Mountain')).not.toBeNull());

    fireEvent.click(getSaveButton());

    await waitFor(() => expect(onUpdateEvent).toHaveBeenCalled());
    const [, input] = onUpdateEvent.mock.calls[0] as [string, { tagIds?: string[] }];
    // Not undefined (omitted) and not [] (cleared) — the same unchanged set the event opened with.
    expect(input.tagIds).toEqual(['tag-1']);
  });

  it('saving a brand-new event with no tags at all sends an empty tagIds array, not undefined', async () => {
    const { onUpdateEvent } = renderEventFormCard(buildEvent({ tags: [] }));

    await waitFor(() => expect(getTagsInput()).not.toBeNull());

    fireEvent.click(getSaveButton());

    await waitFor(() => expect(onUpdateEvent).toHaveBeenCalled());
    const [, input] = onUpdateEvent.mock.calls[0] as [string, { tagIds?: string[] }];
    expect(input.tagIds).toEqual([]);
  });
});

// #2057: EventFormCard's "Generate social card" button only ever gets exercised indirectly —
// EventSocialCardDialog.test.tsx covers the dialog's own internals in isolation, with a
// hand-built event prop of its own, but nothing asserted that clicking the button in
// EventFormCard actually opens that dialog wired to *this* card's event. These two tests cover
// the wiring itself, not the dialog's internal logic (already covered above).
describe('EventFormCard — Generate social card wiring (#2057)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    putBodies.length = 0;
  });

  function getGenerateSocialCardButton() {
    return screen.getByRole('button', { name: 'Generate social card' });
  }

  it('opens EventSocialCardDialog when "Generate social card" is clicked', async () => {
    renderEventFormCard(buildEvent());

    expect(screen.queryByTestId('event-social-card-canvas')).toBeNull();

    fireEvent.click(getGenerateSocialCardButton());

    await waitFor(() => expect(screen.getByTestId('event-social-card-canvas')).not.toBeNull());
  });

  it('opens the dialog reflecting this event\'s own editions, not a blank/default one', async () => {
    // No editions at all (buildEvent's default) renders the dialog's explicit "no photos" empty
    // state — one DOM-visible signal, out of several the dialog exposes, that it drew from the
    // same `event` prop EventFormCard was rendered with, not some other event.
    renderEventFormCard(buildEvent({ editions: [] }));

    fireEvent.click(getGenerateSocialCardButton());

    await waitFor(() => expect(screen.getByTestId('event-social-card-canvas')).not.toBeNull());
    expect(screen.getByText(/No photos on this event's editions yet/)).not.toBeNull();
  });

  it('opens the dialog with this event\'s own gallery photo listed in the background picker', async () => {
    const editions = [
      buildEdition({
        galleries: [{ url: 'https://example.com/a.jpg', title: null, titleEn: null, photographerName: 'Anna', photographerSlug: null, sortOrder: 0 }],
      }),
    ];
    renderEventFormCard(buildEvent({ editions }));

    fireEvent.click(getGenerateSocialCardButton());

    await waitFor(() => expect(screen.getByTestId('event-social-card-canvas')).not.toBeNull());
    // Confirms the dialog received *this* event's editions/galleries, not an empty/default one —
    // the "no photos" empty state (asserted in the sibling test above) would show instead
    // otherwise.
    expect(screen.getByAltText('Photo by Anna')).not.toBeNull();
  });
});
