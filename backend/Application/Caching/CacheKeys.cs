namespace Utanvega.Backend.Application.Caching;

/// <summary>
/// Centralized cache key definitions. Used by both CachingBehavior (via ICacheable)
/// and CacheInvalidator (for targeted eviction on writes).
/// </summary>
public static class CacheKeys
{
    // Trails
    public static string Trails(bool includeArchived, bool publishedOnly) =>
        $"trails:{includeArchived}:{publishedOnly}";
    public static string Trail(string slug) => $"trail:{slug}";
    public static string Geometry(string slug) => $"geometry:{slug}";
    public static string GeometriesAll => "geometries:all";
    // #1173: the GPX feed's creator/text brand now varies by lang, so the lang dimension
    // must be part of the key — otherwise whichever lang request hits first poisons the
    // 24h cache entry for the other lang.
    public static string Gpx(string slug, bool isEnglish) => $"gpx:{slug}:{(isEnglish ? "en" : "is")}";
    public static string Trending(int count, int days) => $"trending:{count}:{days}";

    /// <summary>
    /// Same version-tagging approach as Calendar — the threshold param can't be enumerated on write,
    /// so bumping the version effectively orphans every cached duplicate-scan response.
    /// </summary>
    public static string TrailDuplicates(int version, double threshold) =>
        $"trail-duplicates:{version}:{threshold}";

    /// <summary>Version token incremented on every trail write (create/update/delete/bulk).</summary>
    public static string TrailDuplicatesVersion => "trail-duplicates:version";

    // Activities
    public static string LeaderboardVersion(string trailSlug) => $"leaderboard:{trailSlug}:version";
    public static string Leaderboard(string trailSlug, int version, int limit) => $"leaderboard:{trailSlug}:{version}:{limit}";

    // Locations
    public static string LocationsAll => "locations:all";
    public static string LocationTree => "locations:tree";
    public static string Location(string slug) => $"location:{slug}";
    public static string LocationCentersAll => "locations:centers:all";

    // Events
    public static string Events(bool includeHidden) => $"events:{includeHidden}";
    public static string Event(string slug, bool includeHidden) => $"event:{slug}:{includeHidden}";

    /// <summary>#1562: GetPublicEventQuery's own key, separate from Event(slug, includeHidden) —
    /// that key still backs the admin-only GetEventQuery, which has no live includeHidden=false caller.</summary>
    public static string EventPublic(string slug) => $"event-public:{slug}";

    /// <summary>
    /// Calendar entries include the event version so bumping the version
    /// effectively orphans all cached calendar responses without needing key enumeration.
    /// </summary>
    public static string Calendar(int version, DateOnly from, DateOnly to) =>
        $"calendar:{version}:{from:yyyy-MM-dd}:{to:yyyy-MM-dd}";

    /// <summary>Same version-tagging approach as Calendar — the year param can't be enumerated on write.</summary>
    public static string EditionsHistory(int version, int year, bool includeCancelled) =>
        $"editions-history:{version}:{year}:{includeCancelled}";

    /// <summary>Fixed key (no per-year param) — explicitly removed by CacheInvalidator, not version-tagged.</summary>
    public static string EditionsHistoryYears => "editions-history:years";

    /// <summary>Version token incremented on every event/edition/race write.</summary>
    public static string EventVersion => "event:version";

    // Organizers
    public static string Organizer(string slug) => $"organizer:{slug}";

    // Analytics
    public static string Analytics => "analytics";

    // PhotoGalleries
    public static string PhotoGalleryImage(Guid id) => $"photo-gallery-image:{id}";
}
