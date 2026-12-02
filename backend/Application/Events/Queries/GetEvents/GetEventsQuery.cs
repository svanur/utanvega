using MediatR;
using Microsoft.EntityFrameworkCore;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Application.Events;
using Utanvega.Backend.Application.PhotoGalleries;
using Utanvega.Backend.Application.Trails.Queries.GetTrails;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Core.Services;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.Events.Queries.GetEvents;

internal record TrailSummary(double Length, string? YoutubeUrl, Core.Entities.TerrainType? TerrainType, Core.Entities.ActivityType ActivityTypeId, double ElevationGain);

public record GetEventsQuery(bool IncludeHidden = false) : IRequest<List<EventSummaryDto>>, ICacheable
{
    public string CacheKey => CacheKeys.Events(IncludeHidden);

    // Admin (IncludeHidden) reads must never be cached: on a multi-instance deployment,
    // invalidation on the writing instance does not reach the in-process caches of the others,
    // leaving the admin events list stale for up to the cache duration. TimeSpan.Zero tells
    // CachingBehavior to skip caching entirely for this variant.
    public TimeSpan CacheDuration => IncludeHidden ? TimeSpan.Zero : TimeSpan.FromHours(1);
}

public class GetEventsQueryHandler : IRequestHandler<GetEventsQuery, List<EventSummaryDto>>
{
    private readonly UtanvegaDbContext _context;
    private readonly IScheduleRuleEngine _scheduleEngine;

    public GetEventsQueryHandler(UtanvegaDbContext context, IScheduleRuleEngine scheduleEngine)
    {
        _context = context;
        _scheduleEngine = scheduleEngine;
    }

    public async Task<List<EventSummaryDto>> Handle(GetEventsQuery request, CancellationToken cancellationToken)
    {
        var query = _context.Events
            .AsNoTracking()
            .AsSplitQuery()
            .Include(e => e.Location)
            .Include(e => e.Organizer)
            .Include(e => e.Editions)
                .ThenInclude(ed => ed.Races)
            .Include(e => e.Editions)
                .ThenInclude(ed => ed.PhotoGalleries)
                    .ThenInclude(g => g.Photographer)
            .Include(e => e.EventTags)
                .ThenInclude(et => et.Tag)
            .AsQueryable();

        if (!request.IncludeHidden)
            query = query.Where(e => e.Status != EventStatus.Hidden && e.Status != EventStatus.Unlisted);

        var events = await query
            .OrderBy(e => e.Name)
            .ToListAsync(cancellationToken);

        // Fetch only the trail fields needed for list view — avoids loading GpxData and ElevationProfile.
        var trailIds = events
            .SelectMany(e => e.Editions)
            .SelectMany(ed => ed.Races)
            .Where(r => r.TrailId.HasValue)
            .Select(r => r.TrailId!.Value)
            .Distinct()
            .ToHashSet();

        var trailSummaries = trailIds.Count > 0
            ? await _context.Trails
                .AsNoTracking()
                .Where(t => trailIds.Contains(t.Id))
                .Select(t => new { t.Id, t.Length, t.YoutubeUrl, t.TerrainType, t.ActivityTypeId, t.ElevationGain })
                .ToDictionaryAsync(t => t.Id, cancellationToken)
            : [];

        TrailSummary? GetTrail(Guid? trailId) =>
            trailId.HasValue && trailSummaries.TryGetValue(trailId.Value, out var ts)
                ? new TrailSummary(ts.Length, ts.YoutubeUrl, ts.TerrainType, ts.ActivityTypeId, ts.ElevationGain)
                : null;

        var now = DateTime.UtcNow;
        var today = DateOnly.FromDateTime(now);
        var oneYearAhead = today.AddYears(1);

        // Series editions derive Date/EndDate live from their races' DateOfRace rather than
        // trusting the stored columns, which nothing keeps in sync — same "derive live, don't
        // store" precedent as ComputeEffectiveRegistrationStatus. Computed once per edition here
        // and reused via EffDate/EffEndDate everywhere below that would otherwise read ed.Date/
        // ed.EndDate raw (ResolveNextDate, hasFutureEdition, ongoingEdition, mostRecentPast,
        // relevantEdition, EndDisplayDate). A Cancelled race's date must not skew the derived
        // min/max (#1261) — excluded here same as every other race-date consumer in this file
        // (relevantRaces, seriesRaces, mostRecentPastRace, activityTypes below). If every dated
        // race ends up excluded (all Cancelled), the filtered list is empty, so
        // IsEditionDateDerivedFromRaces naturally falls back to the stored Date/EndDate rather
        // than deriving from the cancelled set — a deliberate choice, not an accident of the
        // empty-list path.
        var effectiveEditionDates = events
            .SelectMany(e => e.Editions, (e, ed) => (e, ed))
            .ToDictionary(
                x => x.ed.Id,
                x => EditionStatusHelpers.ComputeEffectiveEditionDates(
                    x.e.Type, x.ed.Date, x.ed.EndDate,
                    EditionStatusHelpers.SeriesRaceDates(x.ed.Races)));

        DateOnly? EffDate(EventEdition? ed) => ed != null ? effectiveEditionDates[ed.Id].Date : null;
        DateOnly? EffEndDate(EventEdition? ed) => ed != null ? effectiveEditionDates[ed.Id].EndDate : null;

        return events.Select(e =>
        {
            // Hidden editions are admin-only. On the public path (IncludeHidden=false) they must not
            // influence any of the "what should the public see" computations below. The admin path
            // (IncludeHidden=true, used by the admin events list) keeps the full picture, same as
            // GetAllEventDetailsQuery.
            var editionsForCalc = request.IncludeHidden
                ? e.Editions.ToList()
                : e.Editions.Where(ed => ed.Status != EditionStatus.Hidden).ToList();

            var nextDate = EditionStatusHelpers.ResolveNextEditionDate(
                editionsForCalc, today, EffDate, EffEndDate, e.ScheduleRule, _scheduleEngine);
            // True when a future edition exists — either with a specific date, or a dateless edition for the current year or later
            var hasFutureEdition = editionsForCalc.Any(ed =>
                ((EffEndDate(ed) ?? EffDate(ed)).HasValue && (EffEndDate(ed) ?? EffDate(ed))!.Value >= today) ||
                (!EffDate(ed).HasValue && ed.Year.HasValue && ed.Year.Value >= today.Year));

            // An edition is "ongoing" when it has started (Date <= today) but not yet ended (EndDate ?? Date >= today)
            var ongoingEdition = editionsForCalc.FirstOrDefault(ed =>
                EffDate(ed).HasValue && EffDate(ed)!.Value <= today &&
                (EffEndDate(ed) ?? EffDate(ed)).HasValue && (EffEndDate(ed) ?? EffDate(ed))!.Value >= today);

            // Check for recently-past editions (up to 3 days ago)
            // so events with schedule rules still show as "recently completed"
            var mostRecentPast = editionsForCalc
                .Where(ed => (EffEndDate(ed) ?? EffDate(ed)).HasValue && (EffEndDate(ed) ?? EffDate(ed))!.Value < today)
                .OrderByDescending(ed => EffEndDate(ed) ?? EffDate(ed))
                .Select(ed => EffEndDate(ed) ?? EffDate(ed))
                .FirstOrDefault();

            var recentlyCompleted = e.Status != EventStatus.Cancelled
                && ongoingEdition == null
                && mostRecentPast.HasValue
                && (today.DayNumber - mostRecentPast.Value.DayNumber) <= 3;

            int? daysUntil;
            DateOnly? displayDate;
            if (ongoingEdition != null)
            {
                daysUntil = 0;
                displayDate = EffDate(ongoingEdition);
            }
            else if (recentlyCompleted)
            {
                daysUntil = mostRecentPast!.Value.DayNumber - today.DayNumber;
                // Use the edition's start date as displayDate so the range "start – end" renders correctly.
                // daysUntil stays end-date-based so the -1/-2/-3 countdown is accurate.
                var recentEdition = e.Editions.FirstOrDefault(ed => (EffEndDate(ed) ?? EffDate(ed)) == mostRecentPast);
                displayDate = EffDate(recentEdition) ?? mostRecentPast.Value;
            }
            else if (nextDate.HasValue)
            {
                daysUntil = nextDate.Value.DayNumber - today.DayNumber;
                displayDate = nextDate.Value;
            }
            else
            {
                daysUntil = null;
                displayDate = null;
            }

            // Determine the relevant edition for distances/registration
            var relevantEdition = ongoingEdition
                ?? (recentlyCompleted
                    ? editionsForCalc.FirstOrDefault(ed => (EffEndDate(ed) ?? EffDate(ed)) == mostRecentPast)
                    : editionsForCalc
                        .Where(ed => EffDate(ed).HasValue && EffDate(ed)!.Value >= today)
                        .OrderBy(ed => EffDate(ed))
                        .FirstOrDefault());

            var relevantRaces = relevantEdition?.Races
                .Where(r => r.Status != RaceStatus.Cancelled)
                .OrderBy(r => r.SortOrder)
                .ToList();

            // Computed once per relevantEdition and reused for every race drawn from it below —
            // do not re-derive from raw dates a second time.
            var relevantEditionEffectiveRegStatus = relevantEdition != null
                ? EditionStatusHelpers.ComputeEffectiveRegistrationStatus(
                    relevantEdition.Status, relevantEdition.RegistrationStatus, relevantEdition.RegistrationOpens, relevantEdition.RegistrationCloses, now)
                : (RegistrationStatus?)null;

            var distances = relevantRaces?
                .Select(r => {
                    var trail = GetTrail(r.TrailId);
                    var label = !string.IsNullOrWhiteSpace(r.DistanceLabel)
                        ? r.DistanceLabel
                        : trail != null && trail.Length > 0
                            ? $"{trail.Length / 1000.0:0.#} km"
                            : null;
                    var ticketStatus = EditionStatusHelpers.ComputeEffectiveTicketStatus(
                        r.Status, r.TicketStatus, relevantEditionEffectiveRegStatus!.Value,
                        r.DateOfRace, r.StartTime, r.RegistrationOpensMinutesBeforeRace, now);
                    return label != null
                        ? new RaceDistanceSummaryDto(label, ticketStatus.ToString())
                        : null;
                })
                .Where(d => d != null)
                .Cast<RaceDistanceSummaryDto>()
                .ToList();

            var certifications = relevantRaces?
                .Select(r => r.CertifiedBy)
                .Where(c => !string.IsNullOrWhiteSpace(c))
                .Distinct()
                .Cast<string>()
                .ToList();

            var championshipCategories = relevantRaces?
                .Select(r => r.ChampionshipCategory)
                .Where(c => !string.IsNullOrWhiteSpace(c))
                .Distinct()
                .Cast<string>()
                .ToList();

            var itraPoints = relevantRaces?
                .Where(r => r.ItraPoints.HasValue)
                .Select(r => r.ItraPoints!.Value)
                .Distinct()
                .OrderBy(p => p)
                .ToList();

            var youtubeUrl = relevantRaces?
                .Select(r => GetTrail(r.TrailId)?.YoutubeUrl)
                .FirstOrDefault(u => !string.IsNullOrWhiteSpace(u));

            List<SeriesRaceDto>? seriesRaces = null;
            if (e.Type == EventType.Series)
            {
                seriesRaces = editionsForCalc
                    .SelectMany(ed => {
                        // Each edition in the series has its own registration window — compute
                        // once per edition and reuse for all its races below.
                        var edEffectiveRegStatus = EditionStatusHelpers.ComputeEffectiveRegistrationStatus(
                            ed.Status, ed.RegistrationStatus, ed.RegistrationOpens, ed.RegistrationCloses, now);

                        return ed.Races
                            .Where(r => r.Status != RaceStatus.Cancelled
                                && r.DateOfRace.HasValue
                                && r.DateOfRace.Value >= today
                                && r.DateOfRace.Value <= oneYearAhead)
                            .Select(r => new SeriesRaceDto(
                                r.Id,
                                r.Name,
                                r.NameEn,
                                r.DateOfRace,
                                r.StartTime,
                                !string.IsNullOrWhiteSpace(r.DistanceLabel) ? r.DistanceLabel
                                    : GetTrail(r.TrailId) is { Length: > 0 } st ? $"{st.Length / 1000.0:0.#} km"
                                    : null,
                                r.DistanceLabelEn,
                                GetTrail(r.TrailId)?.ElevationGain,
                                EditionStatusHelpers.ComputeEffectiveTicketStatus(
                                    r.Status, r.TicketStatus, edEffectiveRegStatus,
                                    r.DateOfRace, r.StartTime, r.RegistrationOpensMinutesBeforeRace, now).ToString(),
                                ed.RegistrationUrl
                            ));
                    })
                    .OrderBy(r => r.DateOfRace)
                    .ToList();
            }

            // #1244: a Series event's whole season edition reads as "ongoing" for its entire span
            // (see ongoingEdition above, and isOngoingPastDayTwo on the frontend) — correct for the
            // edition as a whole, but it means recentlyCompleted (gated on ongoingEdition == null)
            // can never fire for an individual race within that span. Compute race-level recency
            // independently, same 3-day window as mostRecentPast/recentlyCompleted, but without that
            // gate, so e.g. a Thursday heat that just raced still surfaces even though the season
            // keeps going into next week.
            SeriesRaceDto? recentlyCompletedSeriesRace = null;
            if (e.Type == EventType.Series)
            {
                var mostRecentPastRace = editionsForCalc
                    .SelectMany(ed => ed.Races
                        .Where(r => r.Status != RaceStatus.Cancelled && r.DateOfRace.HasValue && r.DateOfRace.Value < today)
                        .Select(r => (Edition: ed, Race: r)))
                    .OrderByDescending(x => x.Race.DateOfRace)
                    .FirstOrDefault();

                if (e.Status != EventStatus.Cancelled
                    && mostRecentPastRace.Race != null
                    && (today.DayNumber - mostRecentPastRace.Race.DateOfRace!.Value.DayNumber) <= 3)
                {
                    var recentRaceEdition = mostRecentPastRace.Edition;
                    var recentRace = mostRecentPastRace.Race;
                    var recentEdEffectiveRegStatus = EditionStatusHelpers.ComputeEffectiveRegistrationStatus(
                        recentRaceEdition.Status, recentRaceEdition.RegistrationStatus, recentRaceEdition.RegistrationOpens, recentRaceEdition.RegistrationCloses, now);

                    recentlyCompletedSeriesRace = new SeriesRaceDto(
                        recentRace.Id,
                        recentRace.Name,
                        recentRace.NameEn,
                        recentRace.DateOfRace,
                        recentRace.StartTime,
                        !string.IsNullOrWhiteSpace(recentRace.DistanceLabel) ? recentRace.DistanceLabel
                            : GetTrail(recentRace.TrailId) is { Length: > 0 } rst ? $"{rst.Length / 1000.0:0.#} km"
                            : null,
                        recentRace.DistanceLabelEn,
                        GetTrail(recentRace.TrailId)?.ElevationGain,
                        EditionStatusHelpers.ComputeEffectiveTicketStatus(
                            recentRace.Status, recentRace.TicketStatus, recentEdEffectiveRegStatus,
                            recentRace.DateOfRace, recentRace.StartTime, recentRace.RegistrationOpensMinutesBeforeRace, now).ToString(),
                        recentRaceEdition.RegistrationUrl
                    );
                }
            }

            var isMountainRace = editionsForCalc
                .SelectMany(ed => ed.Races)
                .Any(r => GetTrail(r.TrailId)?.TerrainType == Core.Entities.TerrainType.Mountainous);

            var terrainType = editionsForCalc
                .SelectMany(ed => ed.Races)
                .Select(r => GetTrail(r.TrailId)?.TerrainType)
                .Where(t => t != null)
                .GroupBy(t => t)
                .OrderByDescending(g => g.Count())
                .Select(g => g.Key!.Value.ToString())
                .FirstOrDefault();

            // Derive activity types from races: explicit ActivityType on race takes precedence over trail's type
            var activityTypes = editionsForCalc
                .SelectMany(ed => ed.Races)
                .Where(r => r.Status != RaceStatus.Cancelled)
                .Select(r => (r.ActivityType?.ToString() ?? GetTrail(r.TrailId)?.ActivityTypeId.ToString()))
                .Where(a => a != null)
                .Distinct()
                .OrderBy(a => a)
                .Cast<string>()
                .ToList();

            return new EventSummaryDto(
                e.Id,
                e.Name,
                e.Slug,
                e.Description,
                e.NameEn,
                e.DescriptionEn,
                e.Type.ToString(),
                e.ActivityType.ToString(),
                e.Status.ToString(),
                e.Organizer?.Name ?? e.OrganizerName,
                e.OrganizerNameEn,
                e.OrganizerWebsite ?? e.Organizer?.Website,
                e.OrganizerId,
                e.AlertMessage,
                e.AlertMessageEn,
                e.AlertSeverity,
                e.LocationId,
                e.Location?.Name,
                e.ScheduleRule,
                e.SocialLinks,
                nextDate,
                daysUntil,
                editionsForCalc.Count,
                e.CreatedAt,
                e.UpdatedAt,
                displayDate,
                distances?.Count > 0 ? distances : null,
                relevantEdition?.RegistrationUrl,
                relevantEditionEffectiveRegStatus?.ToString(),
                relevantEdition?.ResultsUrl,
                certifications?.Count > 0 ? certifications : null,
                youtubeUrl,
                championshipCategories?.Count > 0 ? championshipCategories : null,
                itraPoints?.Count > 0 ? itraPoints : null,
                seriesRaces?.Count > 0 ? seriesRaces : null,
                e.GpxPointLat,
                e.GpxPointLng,
                IsMountainRace: isMountainRace,
                TerrainType: terrainType,
                HasFutureEdition: hasFutureEdition,
                EndDisplayDate: EffEndDate(relevantEdition),
                ActivityTypes: activityTypes.Count > 0 ? activityTypes : null,
                EditionStatus: relevantEdition?.Status.ToString(),
                EditionEffectiveCancelled: relevantEdition != null
                    && EditionStatusHelpers.ComputeEffectiveCancelled(relevantEdition.Status, relevantEdition.Races.Select(r => r.Status).ToList()),
                OrganizerSlug: e.Organizer != null ? e.Organizer.Slug : null,
                Galleries: relevantEdition?.PhotoGalleries.ToPublicDtos() ?? [],
                // NeedsReview is an internal admin bookmark flag. The public path (IncludeHidden=false)
                // must never leak it; only the admin events list (IncludeHidden=true) sees the real aggregate.
                AnyEditionNeedsReview: request.IncludeHidden && editionsForCalc.Any(ed => ed.NeedsReview),
                AnyEditionUnconfirmed: request.IncludeHidden && editionsForCalc.Any(ed => ed.Status == EditionStatus.Unconfirmed),
                RegistrationCloses: relevantEdition?.RegistrationCloses,
                RegistrationOpens: relevantEdition?.RegistrationOpens,
                RecentlyCompletedSeriesRace: recentlyCompletedSeriesRace,
                LocationType: e.Location?.Type.ToString(),
                Tags: e.EventTags
                    .Select(et => new TagInfoDto(et.Tag.Name, et.Tag.NameEn, et.Tag.Slug, et.Tag.Color))
                    .ToList()
            );
        }).ToList();
    }
}
