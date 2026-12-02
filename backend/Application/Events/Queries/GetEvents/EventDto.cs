namespace Utanvega.Backend.Application.Events.Queries.GetEvents;

using Utanvega.Backend.Application.PhotoGalleries;
using Utanvega.Backend.Application.Trails.Queries.GetTrails;
using Utanvega.Backend.Core.Entities;

public record RaceDistanceSummaryDto(
    string Label,
    string? TicketStatus
);

public record SeriesRaceDto(
    Guid RaceId,
    string RaceName,
    string? RaceNameEn,
    DateOnly? DateOfRace,
    TimeOnly? StartTime,
    string? DistanceLabel,
    string? DistanceLabelEn,
    double? TrailElevationGain,
    string TicketStatus,
    string? RegistrationUrl
);

public record EventSummaryDto(
    Guid Id,
    string Name,
    string Slug,
    string? Description,
    string? NameEn,
    string? DescriptionEn,
    string Type,
    string ActivityType,
    string Status,
    string? OrganizerName,
    string? OrganizerNameEn,
    string? OrganizerWebsite,
    Guid? OrganizerId,
    string? AlertMessage,
    string? AlertMessageEn,
    string? AlertSeverity,
    Guid? LocationId,
    string? LocationName,
    ScheduleRule? ScheduleRule,
    List<SocialLink>? SocialLinks,
    DateOnly? NextEditionDate,
    int? DaysUntil,
    int EditionCount,
    DateTime CreatedAt,
    DateTime? UpdatedAt,
    DateOnly? DisplayDate = null,
    List<RaceDistanceSummaryDto>? Distances = null,
    string? RegistrationUrl = null,
    string? RegistrationStatus = null,
    string? ResultsUrl = null,
    List<string>? Certifications = null,
    string? YoutubeUrl = null,
    List<string>? ChampionshipCategories = null,
    List<int>? ItraPoints = null,
    List<SeriesRaceDto>? SeriesRaces = null,
    double? GpxPointLat = null,
    double? GpxPointLng = null,
    bool IsMountainRace = false,
    string? TerrainType = null,
    bool HasFutureEdition = false,
    DateOnly? EndDisplayDate = null,
    List<string>? ActivityTypes = null,
    string? EditionStatus = null,
    bool EditionEffectiveCancelled = false,
    string? OrganizerSlug = null,
    List<PublicPhotoGalleryDto>? Galleries = null,
    // Aggregate across this event's editions, not the same thing as EventEditionDto.NeedsReview
    // (a single edition's own flag) — true when at least one edition is bookmarked for review, so
    // the admin events list can filter to "events with something to look at" without fetching the
    // full edition list per row.
    bool AnyEditionNeedsReview = false,
    // Same pattern as AnyEditionNeedsReview above, but for EditionStatus.Unconfirmed — true when at
    // least one edition (not necessarily the relevant/current one) is Unconfirmed, so the admin events
    // list can filter/flag events that still need edition confirmation, independent of EditionStatus
    // (which only reflects the single relevant edition).
    bool AnyEditionUnconfirmed = false,
    // Raw registration close instant for the relevant edition, alongside the already-derived
    // RegistrationStatus string — lets the frontend gate UI (e.g. the resale link) on "has
    // registration actually closed" without re-deriving it from RegistrationStatus alone.
    DateTime? RegistrationCloses = null,
    // #1926: raw registration open instant for the relevant edition, mirroring RegistrationCloses
    // above — lets the events-list UI show "Registration opens <date>" for a NotStarted edition
    // instead of rendering nothing, the same chip CompetitionDetailPage already shows (#1863).
    DateTime? RegistrationOpens = null,
    // #1244: Series-only. The most recent individual race (across editionsForCalc, not just the
    // relevant edition) that finished within the last 3 days — independent of whether the season
    // edition as a whole still reads as "ongoing" (see isOngoingPastDayTwo on the frontend). Null
    // for non-Series events and whenever no race in the series finished that recently. Reuses
    // SeriesRaceDto rather than introducing a new shape.
    SeriesRaceDto? RecentlyCompletedSeriesRace = null,
    // #1414: the linked Location's Type (Country/Area/Region/Municipality/Place/Other), surfaced
    // so admin can flag when climate data will be approximate without a separate lookup.
    string? LocationType = null,
    // #1949: tags attached to this event via EventTag, mirroring TrailDto.Tags (GetTrailsQuery).
    List<TagInfoDto>? Tags = null
);

public record RaceDto(
    Guid Id,
    Guid EventEditionId,
    Guid? TrailId,
    string? TrailName,
    string? TrailSlug,
    string Name,
    string? NameEn,
    string? DistanceLabel,
    string? DistanceLabelEn,
    int? CutoffMinutes,
    string? Description,
    string? DescriptionEn,
    string Status,
    int SortOrder,
    string TicketStatus,
    int? MaxParticipants,
    int? ItraPoints,
    string? CertifiedBy,
    string? CertifiedByEn,
    decimal PrizeMoney,
    string? ChampionshipCategory,
    string? ChampionshipCategoryEn,
    DateOnly? DateOfRace,
    TimeOnly? StartTime,
    double? TrailDistanceMeters,
    double? TrailElevationGain,
    string? TrailTerrainType = null,
    string? TrailDifficulty = null,
    string? TrailActivityType = null,
    Dictionary<string, string>? TranslationHashes = null,
    string? ActivityType = null,
    string ResultType = "Time",
    // #1553: per-race registration-opens window, independent of the edition's own
    // RegistrationOpens/Closes. As of #1562, RaceDto itself is admin-only (see RacePublicDto
    // below) — the int offset carries no sensitivity, so keeping it off the public shape is
    // about trimming admin-only surface area, not closing a leak.
    int? RegistrationOpensMinutesBeforeRace = null
);

// Narrowed public-facing projection of RaceDto — withholds DistanceLabelEn, ResultType,
// TranslationHashes and RegistrationOpensMinutesBeforeRace, none of which any frontend
// consumer reads (confirmed by grep; admin's useEvents.ts is the only reader of all four).
// Same pattern as OrganizerPublicDto/PhotographerPublicDto (#1562).
public record RacePublicDto(
    Guid Id,
    Guid EventEditionId,
    Guid? TrailId,
    string? TrailName,
    string? TrailSlug,
    string Name,
    string? NameEn,
    string? DistanceLabel,
    int? CutoffMinutes,
    string? Description,
    string? DescriptionEn,
    string Status,
    int SortOrder,
    string TicketStatus,
    int? MaxParticipants,
    int? ItraPoints,
    string? CertifiedBy,
    string? CertifiedByEn,
    decimal PrizeMoney,
    string? ChampionshipCategory,
    string? ChampionshipCategoryEn,
    DateOnly? DateOfRace,
    TimeOnly? StartTime,
    double? TrailDistanceMeters,
    double? TrailElevationGain,
    string? TrailTerrainType = null,
    string? TrailDifficulty = null,
    string? TrailActivityType = null,
    string? ActivityType = null
);

public record EventEditionDto(
    Guid Id,
    Guid EventId,
    int? Year,
    DateOnly? Date,
    DateOnly? EndDate,
    string? Title,
    string? TitleEn,
    string? RegistrationUrl,
    string? ResultsUrl,
    string? Notes,
    string? NotesEn,
    string RegistrationStatus,
    Guid? TrailId,
    string? TrailName,
    string? TrailSlug,
    List<RaceDto> Races,
    List<PublicPhotoGalleryDto> Galleries,
    DateTime CreatedAt,
    DateTime? UpdatedAt,
    Dictionary<string, string>? TranslationHashes = null,
    string Status = "Confirmed",
    bool EffectiveCancelled = false,
    DateTime? RegistrationOpens = null,
    DateTime? RegistrationCloses = null,
    bool NeedsReview = false,
    // #927: same "primary race" concept as EditionHistoryRowDto (backend/Application/Events/Queries/
    // GetEditionsHistory/GetEditionsHistoryQuery.cs) — among this edition's races, the one whose
    // linked trail has the greatest Length. Both null when no race is linked to a trail; reimplemented
    // in GetEventQueryHandler rather than shared, since the two queries' edition shapes differ.
    double[]? PrimaryElevationProfile = null,
    string? PrimaryTerrainType = null
);
