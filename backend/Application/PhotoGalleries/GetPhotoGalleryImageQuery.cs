using MediatR;
using Microsoft.EntityFrameworkCore;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.PhotoGalleries;

/// <summary>
/// Backs <c>GET /api/v1/media/photo-galleries/{id}/image</c> (#2060, moved off the
/// <c>/api/v1/admin/</c> prefix in #2062) — a server-side proxy for the
/// Social Media background picker. Many PhotoGallery rows store a <c>sportmyndir.is</c> URL, which
/// sends no Access-Control-Allow-Origin, so loading it directly with <c>img.crossOrigin='anonymous'</c>
/// (required so the picker's canvas isn't tainted) fails. Fetching it server-side and re-serving it
/// from our own origin sidesteps that — the upstream host's CORS posture no longer matters.
///
/// Id-scoped only: the caller never supplies a raw URL, only the PhotoGallery row id, so this can
/// never be turned into an open fetch-any-URL proxy.
///
/// #2070 note: this proxy stays in place as a permanent fallback even now that
/// <c>PhotoGalleryUrlRehostService</c> re-hosts most PhotoGallery.Url values into our own storage at
/// save time — a row that still carries an external Url (re-host failed, or predates #2070) still
/// needs this to work, and a row already pointing at our own storage simply passes straight through
/// it unchanged.
/// </summary>
public record GetPhotoGalleryImageQuery(Guid Id) : IRequest<PhotoGalleryImageResult?>, ICacheable
{
    public string CacheKey => CacheKeys.PhotoGalleryImage(Id);

    // A repeat request for the same gallery (e.g. the picker re-rendering, or the same background
    // picked again) is served from the in-process cache instead of re-fetching from sportmyndir.is
    // every time. Matches GetTrailGpxQuery's 24h duration for the same "rarely-if-ever changes"
    // reasoning — a gallery's Url is edited far less often than it's viewed.
    public TimeSpan CacheDuration => TimeSpan.FromHours(24);
}

public record PhotoGalleryImageResult(byte[] Content, string ContentType);

/// <summary>
/// Thrown when the "PhotoGalleryImage" <see cref="HttpClient"/>'s own configured
/// <see cref="HttpClient.Timeout"/> expires while fetching or streaming the upstream image — as
/// opposed to the caller (ultimately <c>HttpContext.RequestAborted</c>) aborting the request, which
/// instead surfaces as a plain <see cref="OperationCanceledException"/>/<see cref="TaskCanceledException"/>.
/// Both would otherwise be the same indistinguishable <see cref="TaskCanceledException"/>; the
/// endpoint (<c>Program.cs</c>) uses this distinct type to log-and-502 only the genuine-timeout
/// case, never a client-initiated abort. See #2063.
/// </summary>
public sealed class UpstreamImageTimeoutException(Guid photoGalleryId, TimeSpan timeout)
    : Exception($"Upstream image fetch for PhotoGallery {photoGalleryId} timed out after {timeout.TotalSeconds}s.");

public class GetPhotoGalleryImageQueryHandler : IRequestHandler<GetPhotoGalleryImageQuery, PhotoGalleryImageResult?>
{
    private readonly UtanvegaDbContext _context;
    private readonly IHttpClientFactory _httpClientFactory;

    public GetPhotoGalleryImageQueryHandler(UtanvegaDbContext context, IHttpClientFactory httpClientFactory)
    {
        _context = context;
        _httpClientFactory = httpClientFactory;
    }

    public async Task<PhotoGalleryImageResult?> Handle(GetPhotoGalleryImageQuery request, CancellationToken cancellationToken)
    {
        var url = await _context.PhotoGalleries
            .AsNoTracking()
            .Where(g => g.Id == request.Id)
            .Select(g => g.Url)
            .FirstOrDefaultAsync(cancellationToken);

        // Null (not found) is distinct from an upstream fetch failure below — the endpoint maps
        // this to 404, the latter to 502, so the two must stay distinguishable.
        if (url == null) return null;

        // #2064 (SSRF): PhotoGallery.Url is unrestricted free text (Core/Entities/PhotoGallery.cs)
        // entered by an admin, and this handler fetches it server-side on behalf of any
        // unauthenticated caller who merely knows a valid gallery id. Without this check a
        // malicious Url could make the server itself issue requests to internal services, the
        // loopback interface, or a cloud metadata endpoint. Thrown as InvalidOperationException —
        // the same type the handler already uses for other fetch-abort cases — so the endpoint's
        // existing catch block (Program.cs) maps this to the same 502, not a new status code.
        await PhotoUrlFetchSafety.EnsureUrlIsFetchSafeAsync(url, request.Id, cancellationToken);

        var client = _httpClientFactory.CreateClient("PhotoGalleryImage");

        // #2063: a linked CancellationTokenSource lets a genuine upstream timeout (the
        // "PhotoGalleryImage" client's own configured Timeout firing) be told apart from the
        // caller aborting (cancellationToken itself being cancelled) — both would otherwise
        // surface as the same TaskCanceledException. CancelAfter mirrors the client's own
        // Timeout rather than a second hardcoded duration, so the two can't drift apart.
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(client.Timeout);

        try
        {
            // #2070: the bounded/streamed/redirect-capped fetch itself now lives in
            // BoundedUrlFetcher, shared with the save-time re-host — see that type for the
            // byte-cap/redirect-hop/SSRF-revalidation reasoning.
            var fetched = await BoundedUrlFetcher.FetchAsync(client, url, request.Id, timeoutCts.Token);
            return new PhotoGalleryImageResult(fetched.Content, fetched.ContentType);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            // timeoutCts fired on its own CancelAfter deadline, not because the caller cancelled
            // — i.e. the upstream host itself was too slow. Reported as a distinct exception type
            // so the endpoint can log-and-502 this case without conflating it with a client abort.
            throw new UpstreamImageTimeoutException(request.Id, client.Timeout);
        }
    }
}
