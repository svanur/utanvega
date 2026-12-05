import { useCallback, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './api';
import type { LocationType } from './useLocations';

export type DayOfWeek = 'Sunday' | 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday';
export type ScheduleType = 'Yearly' | 'Seasonal' | 'Fixed' | 'Approximate';
export type EventType = 'Race' | 'Series' | 'Social' | 'Advertisement' | 'Festival' | 'Other';
export type ActivityType = 'TrailRunning' | 'Running' | 'Cycling' | 'Hiking' | 'FunRun' | 'ObstacleCourse' | 'CrossCountryRun' | 'Swim' | 'Canicross' | 'IronMan' | 'Other';
export type EventStatus = 'Unconfirmed' | 'Active' | 'Cancelled' | 'Hidden' | 'Unlisted';
export type RegistrationStatus = 'NotStarted' | 'Open' | 'Closed' | 'NotRequired' | 'Invitational';
export type RaceStatus = 'Active' | 'Completed' | 'Cancelled' | 'Hidden';
export type EditionStatus = 'Confirmed' | 'Unconfirmed' | 'Cancelled' | 'Hidden' | 'Completed';
export type TicketStatus = 'Available' | 'AlmostSoldOut' | 'SoldOut' | 'Closed' | 'NotStarted' | 'Free' | 'Invitational';
export type ResultType = 'Time' | 'Distance' | 'Laps';
export type AlertSeverity = 'info' | 'success' | 'warning' | 'error';

export interface SocialLink {
    type: string;
    url: string;
}

export interface ScheduleRule {
    type: ScheduleType;
    month?: number;
    weekOfMonth?: number;
    dayOfMonth?: number;
    dayOfWeek?: DayOfWeek;
    monthStart?: number;
    monthEnd?: number;
    date?: string;
}

export interface RaceDto {
    id: string;
    eventEditionId: string;
    trailId: string | null;
    trailName: string | null;
    trailSlug: string | null;
    name: string;
    nameEn: string | null;
    distanceLabel: string | null;
    distanceLabelEn: string | null;
    cutoffMinutes: number | null;
    description: string | null;
    descriptionEn: string | null;
    status: RaceStatus;
    sortOrder: number;
    ticketStatus: TicketStatus;
    resultType: ResultType;
    maxParticipants: number | null;
    itraPoints: number | null;
    certifiedBy: string | null;
    certifiedByEn: string | null;
    prizeMoney: number;
    championshipCategory: string | null;
    championshipCategoryEn: string | null;
    dateOfRace: string | null;
    startTime: string | null;
    trailDistanceMeters: number | null;
    trailElevationGain: number | null;
    activityType: ActivityType | null;
    translationHashes?: Record<string, string>;
    // #1553: independent per-race registration-opens window — null means "no window of its own,
    // fall back to the edition's shared RegistrationOpens/Closes".
    registrationOpensMinutesBeforeRace: number | null;
}

// Mirrors backend's PublicPhotoGalleryDto (and frontend's identically-shaped PublicPhotoGallery)
// — a read-only summary for the edition meta row. Full CRUD shape/state lives in
// usePhotoGalleries's own PhotoGalleryDto, used by PhotoGalleryManager inside the Edit dialog.
export interface EditionPhotoGallery {
    url: string;
    title: string | null;
    titleEn: string | null;
    photographerName: string | null;
    photographerSlug: string | null;
    sortOrder: number;
}

export interface EventEditionDto {
    id: string;
    eventId: string;
    year: number | null;
    date: string | null;
    endDate: string | null;
    title: string | null;
    titleEn: string | null;
    registrationUrl: string | null;
    resultsUrl: string | null;
    notes: string | null;
    notesEn: string | null;
    registrationStatus: RegistrationStatus;
    registrationOpens: string | null;
    registrationCloses: string | null;
    trailId: string | null;
    trailName: string | null;
    trailSlug: string | null;
    races: RaceDto[];
    galleries: EditionPhotoGallery[];
    createdAt: string;
    updatedAt: string | null;
    translationHashes?: Record<string, string>;
    status: EditionStatus;
    effectiveCancelled: boolean;
    needsReview: boolean;
}

export interface SeriesRaceDto {
    raceId: string;
    raceName: string;
    dateOfRace: string | null;
    startTime: string | null;
    distanceLabel: string | null;
    distanceLabelEn: string | null;
    ticketStatus: string;
    registrationUrl: string | null;
}

// #1950: tags attached to this event via EventTag — mirrors backend's TagInfoDto
// (GetEventQuery.cs/GetEventsQuery.cs), which carries no id of its own (unlike TrailTagInfo's
// tagId in useTrails.ts) — EventFormCard resolves the Guid id it needs to build tagIds on save by
// matching this slug against useTags()'s own TagDto list.
export type EventTagInfo = {
    name: string;
    nameEn: string | null;
    slug: string;
    color: string | null;
};

export interface EventSummaryDto {
    id: string;
    name: string;
    nameEn: string | null;
    slug: string;
    description: string | null;
    descriptionEn: string | null;
    type: EventType;
    activityType: ActivityType;
    status: EventStatus;
    organizerName: string | null;
    organizerNameEn: string | null;
    organizerWebsite: string | null;
    organizerId: string | null;
    organizerSlug: string | null;
    alertMessage: string | null;
    alertMessageEn: string | null;
    alertSeverity: AlertSeverity | null;
    locationId: string | null;
    locationName: string | null;
    // #1414: the linked Location's Type (Country/Area/Region/Municipality/Place/Other) — lets
    // admin flag when climate data will be approximate without a separate locations fetch.
    locationType: LocationType | null;
    scheduleRule: ScheduleRule | null;
    socialLinks: SocialLink[] | null;
    nextEditionDate: string | null;
    daysUntil: number | null;
    editionCount: number;
    createdAt: string;
    updatedAt: string | null;
    seriesRaces: SeriesRaceDto[] | null;
    gpxPointLat: number | null;
    gpxPointLng: number | null;
    isMountainRace: boolean;
    terrainType: string | null;
    hasFutureEdition: boolean;
    endDisplayDate: string | null;
    translationHashes?: Record<string, string>;
    editionStatus: EditionStatus | null;
    editionEffectiveCancelled: boolean;
    // Aggregate across this event's editions, not the same thing as EventEditionDto.needsReview
    // (a single edition's own flag) — true when at least one edition is bookmarked for review.
    anyEditionNeedsReview: boolean;
    // Same pattern as anyEditionNeedsReview, but for EditionStatus.Unconfirmed — true when at
    // least one edition (not necessarily editionStatus, the relevant/current one) is Unconfirmed.
    anyEditionUnconfirmed: boolean;
    // #1950: optional/nullable to match backend's `List<TagInfoDto>? Tags = null` — existing
    // fixtures across the test suite that predate this field compile unchanged.
    tags?: EventTagInfo[] | null;
    // #1990: the relevant/current edition's registration-opens date — needed by the Social Media
    // page to filter "events that opened registration this month" without a per-edition fetch.
    // Optional/nullable for the same reason as `tags` above — backend's `DateTime? RegistrationOpens
    // = null` is nullable, and marking it optional here keeps pre-existing fixtures compiling.
    registrationOpens?: string | null;
}

export interface EventDetailDto extends EventSummaryDto {
    upcomingDates: string[];
    editions: EventEditionDto[];
    translationHashes?: Record<string, string>;
}

export interface CreateEventInput {
    name: string;
    nameEn?: string;
    slug?: string;
    description?: string;
    descriptionEn?: string;
    type: EventType;
    activityType: ActivityType;
    status: EventStatus;
    organizerName?: string;
    organizerNameEn?: string;
    organizerWebsite?: string;
    organizerId?: string | null;
    alertMessage?: string;
    alertMessageEn?: string;
    alertSeverity?: AlertSeverity;
    locationId?: string | null;
    scheduleRule?: ScheduleRule | null;
    socialLinks?: SocialLink[] | null;
    gpxPointLat?: number | null;
    gpxPointLng?: number | null;
    // #1950: Guid list, mirrors UpdateEventInput's own tagIds below — null/omitted means no
    // change on the backend (UpdateEventCommand.cs:95), so always send the full current set.
    tagIds?: string[];
}

export interface UpdateEventInput {
    id: string;
    name: string;
    slug?: string;
    nameEn?: string;
    description?: string;
    descriptionEn?: string;
    type: EventType;
    activityType: ActivityType;
    status: EventStatus;
    organizerName?: string;
    organizerNameEn?: string;
    organizerWebsite?: string;
    organizerId?: string | null;
    alertMessage?: string;
    alertMessageEn?: string;
    alertSeverity?: AlertSeverity;
    locationId?: string | null;
    scheduleRule?: ScheduleRule | null;
    socialLinks?: SocialLink[] | null;
    gpxPointLat?: number | null;
    gpxPointLng?: number | null;
    translationHashes?: Record<string, string>;
    // #1950: Guid list — null/omitted means no change to existing tags on the backend
    // (UpdateEventCommand.cs:95), so EventFormCard's handleSave always sends the full current
    // set rather than omitting it, mirroring TrailFormCard's own tagIds send-on-save pattern.
    tagIds?: string[];
}

export interface CreateEditionInput {
    eventId: string;
    year?: number | null;
    date?: string | null;
    endDate?: string | null;
    title?: string;
    titleEn?: string;
    registrationUrl?: string;
    resultsUrl?: string;
    notes?: string;
    notesEn?: string;
    registrationStatus: RegistrationStatus;
    registrationOpens?: string | null;
    registrationCloses?: string | null;
    trailId?: string | null;
    // Optional, same as UpdateEditionInput's status below — most callers let CreateEditionCommand's
    // own past-date-defaults-to-Completed logic pick it, but EventWizardPage's EditionDetailsStep
    // submits the admin's explicit Step-2 choice.
    status?: EditionStatus;
}

export interface UpdateEditionInput {
    id: string;
    year?: number | null;
    date?: string | null;
    endDate?: string | null;
    title?: string;
    titleEn?: string;
    registrationUrl?: string;
    resultsUrl?: string;
    notes?: string;
    notesEn?: string;
    registrationStatus: RegistrationStatus;
    registrationOpens?: string | null;
    registrationCloses?: string | null;
    trailId?: string | null;
    translationHashes?: Record<string, string>;
    // Optional, patch-if-provided (unlike the other fields here, which are always resent as a full
    // snapshot): most UpdateEditionInput callers don't touch edition status and must not accidentally
    // reset it. Only pass this when you actually intend to change the status.
    status?: EditionStatus;
    // Optional, patch-if-provided for the same reason as status above — TranslationHealth's bulk
    // translation-sync PUT doesn't own this flag and must not silently clear it.
    needsReview?: boolean;
}

export interface CreateRaceInput {
    eventEditionId: string;
    trailId?: string | null;
    name: string;
    nameEn?: string;
    distanceLabel?: string;
    distanceLabelEn?: string;
    cutoffMinutes?: number | null;
    description?: string;
    descriptionEn?: string;
    status: RaceStatus;
    sortOrder: number;
    ticketStatus: TicketStatus;
    resultType: ResultType;
    maxParticipants?: number | null;
    itraPoints?: number | null;
    certifiedBy?: string;
    certifiedByEn?: string;
    prizeMoney: number;
    championshipCategory?: string;
    championshipCategoryEn?: string;
    dateOfRace?: string | null;
    startTime?: string | null;
    registrationOpensMinutesBeforeRace?: number | null;
}

export interface UpdateRaceInput {
    id: string;
    trailId?: string | null;
    name: string;
    nameEn?: string;
    distanceLabel?: string;
    distanceLabelEn?: string;
    cutoffMinutes?: number | null;
    description?: string;
    descriptionEn?: string;
    status: RaceStatus;
    sortOrder: number;
    ticketStatus: TicketStatus;
    resultType: ResultType;
    maxParticipants?: number | null;
    itraPoints?: number | null;
    certifiedBy?: string;
    certifiedByEn?: string;
    prizeMoney: number;
    championshipCategory?: string;
    championshipCategoryEn?: string;
    dateOfRace?: string | null;
    startTime?: string | null;
    activityType?: ActivityType | null;
    translationHashes?: Record<string, string>;
    registrationOpensMinutesBeforeRace?: number | null;
}

export interface GenerateEditionsForSeasonInput {
    eventId: string;
    from: string;
    to: string;
    trailId?: string | null;
    registrationUrl?: string | null;
    seasonStartMonth?: number | null;
    editionName?: string | null;
}

export interface GenerateEditionsForSeasonResult {
    editionIds: string[];
    count: number;
    racesCreated: number;
}

export const EVENTS_QUERY_KEY = ['admin', 'events'] as const;

export function useEvents() {
    const queryClient = useQueryClient();

    const { data: events = [], isLoading: loading, error: queryError } = useQuery({
        queryKey: EVENTS_QUERY_KEY,
        queryFn: () => apiFetch<EventSummaryDto[]>('/api/v1/admin/events'),
        staleTime: 30_000,
    });

    const error = queryError instanceof Error ? queryError.message : queryError ? 'Unknown error' : null;

    const invalidate = useCallback(
        () => queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY }),
        [queryClient]
    );

    const createEvent = async (input: CreateEventInput): Promise<{ id: string; slug: string }> => {
        const result = await apiFetch<{ id: string; slug?: string }>('/api/v1/admin/events', {
            method: 'POST',
            body: JSON.stringify(input),
        });
        if (!result.slug) {
            throw new Error('Event created but the server did not return a slug — check the event list');
        }
        await invalidate();
        return { id: result.id, slug: result.slug };
    };

    const updateEvent = async (id: string, input: Omit<UpdateEventInput, 'id'>) => {
        await apiFetch(`/api/v1/admin/events/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ id, ...input }),
        });
        await invalidate();
    };

    const updateEventSilently = async (id: string, input: Omit<UpdateEventInput, 'id'>) => {
        await apiFetch(`/api/v1/admin/events/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ id, ...input }),
        });
    };

    const patchEventLocally = (id: string, patch: Partial<EventSummaryDto>) => {
        queryClient.setQueryData<EventSummaryDto[]>(EVENTS_QUERY_KEY, prev =>
            prev ? prev.map(e => e.id === id ? { ...e, ...patch } : e) : prev
        );
    };

    const deleteEvent = async (id: string) => {
        await apiFetch(`/api/v1/admin/events/${id}`, { method: 'DELETE' });
        queryClient.setQueryData<EventSummaryDto[]>(EVENTS_QUERY_KEY, prev =>
            prev ? prev.filter(e => e.id !== id) : prev
        );
    };

    const getEvent = async (slug: string) => apiFetch<EventDetailDto>(`/api/v1/admin/events/${slug}`);

    const createEdition = async (input: CreateEditionInput) => {
        const result = await apiFetch<{ id: string }>(`/api/v1/admin/events/${input.eventId}/editions`, {
            method: 'POST',
            body: JSON.stringify(input),
        });
        await invalidate();
        return result.id;
    };

    const updateEdition = async (id: string, input: Omit<UpdateEditionInput, 'id'>) => {
        await apiFetch(`/api/v1/admin/editions/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ id, ...input }),
        });
        await invalidate();
    };

    const updateEditionSilently = async (id: string, input: Omit<UpdateEditionInput, 'id'>) => {
        await apiFetch(`/api/v1/admin/editions/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ id, ...input }),
        });
    };

    const deleteEdition = async (id: string) => {
        await apiFetch(`/api/v1/admin/editions/${id}`, { method: 'DELETE' });
        await invalidate();
    };

    const generateEditionsForSeason = async (input: GenerateEditionsForSeasonInput) => {
        const result = await apiFetch<GenerateEditionsForSeasonResult>(`/api/v1/admin/events/${input.eventId}/editions/generate`, {
            method: 'POST',
            body: JSON.stringify(input),
        });
        await invalidate();
        return result;
    };

    const createRace = async (input: CreateRaceInput) => {
        const result = await apiFetch<{ id: string }>(`/api/v1/admin/editions/${input.eventEditionId}/races`, {
            method: 'POST',
            body: JSON.stringify(input),
        });
        return result.id;
    };

    const updateRace = async (id: string, input: Omit<UpdateRaceInput, 'id'>) => {
        await apiFetch(`/api/v1/admin/races/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ id, ...input }),
        });
    };

    const deleteRace = async (id: string) => {
        await apiFetch(`/api/v1/admin/races/${id}`, { method: 'DELETE' });
    };

    const reorderRaces = async (editionId: string, orderedIds: string[]) => {
        await apiFetch(`/api/v1/admin/editions/${editionId}/races/reorder`, {
            method: 'PUT',
            body: JSON.stringify({ orderedIds }),
        });
    };

    return {
        events,
        loading,
        error,
        refresh: invalidate,
        createEvent,
        updateEvent,
        updateEventSilently,
        patchEventLocally,
        deleteEvent,
        getEvent,
        createEdition,
        updateEdition,
        updateEditionSilently,
        deleteEdition,
        generateEditionsForSeason,
        createRace,
        updateRace,
        deleteRace,
        reorderRaces,
    };
}

export function useEventDetail(slug: string) {
    const queryKey = useMemo(() => ['admin', 'event', slug] as const, [slug]);

    const { data: detail = null, isLoading: loading, error: queryError, refetch } = useQuery({
        queryKey,
        queryFn: () => apiFetch<EventDetailDto>(`/api/v1/admin/events/${slug}`),
        enabled: !!slug,
        staleTime: 30_000,
    });

    const queryClient = useQueryClient();

    const error = queryError instanceof Error ? queryError.message : queryError ? 'Failed to load event' : null;

    const setDetail = useCallback((updater: EventDetailDto | null | ((prev: EventDetailDto | null) => EventDetailDto | null)) => {
        queryClient.setQueryData<EventDetailDto | null>(queryKey, prev => {
            if (typeof updater === 'function') return updater(prev ?? null);
            return updater;
        });
    }, [queryClient, queryKey]);

    const refresh = useCallback(() => { void refetch(); }, [refetch]);

    const invalidateEventsList = useCallback(
        () => queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY }),
        [queryClient]
    );

    // #953: unlike refresh() above (fire-and-forget, for callers that just want the cache eventually
    // brought current), EventWizardPage's RacesStep needs to *await* a genuinely fresh fetch — a
    // manual refetch() call always hits the network regardless of staleTime, which a reactive read of
    // `detail` alone can't guarantee (staleTime 30_000 means a remount within that window would
    // otherwise silently reuse a pre-mutation cached snapshot).
    return { detail, loading, error, refresh, refetch, setDetail, invalidateEventsList };
}

export function useEventMutations() {
    const queryClient = useQueryClient();

    const invalidateEvents = () => queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });

    const createEvent = useMutation({
        mutationFn: (input: CreateEventInput) =>
            apiFetch<{ id: string; slug?: string }>('/api/v1/admin/events', {
                method: 'POST',
                body: JSON.stringify(input),
            }),
        onSuccess: () => invalidateEvents(),
    });

    const updateEvent = useMutation({
        mutationFn: ({ id, input }: { id: string; input: Omit<UpdateEventInput, 'id'> }) =>
            apiFetch(`/api/v1/admin/events/${id}`, {
                method: 'PUT',
                body: JSON.stringify({ id, ...input }),
            }),
        onSuccess: () => invalidateEvents(),
    });

    return { createEvent, updateEvent };
}
