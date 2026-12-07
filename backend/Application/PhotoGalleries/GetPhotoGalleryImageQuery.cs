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

public class GetPhotoGalleryImageQueryHandler : IRequestHandler<GetPhotoGalleryImageQuery, PhotoGalleryImageResult?>
{
    // Bounds the server-initiated fetch of a third-party URL — this is a proxy for arbitrary
    // upstream photo hosts, so an unbounded read could be used to exhaust memory on a single
    // request. 15 MB comfortably covers a full-res event photo while staying well short of
    // anything resembling a DoS vector.
    private const long MaxContentBytes = 15 * 1024 * 1024;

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

        var client = _httpClientFactory.CreateClient("PhotoGalleryImage");

        using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"Upstream image fetch for PhotoGallery {request.Id} failed with status {(int)response.StatusCode}.");
        }

        var contentType = response.Content.Headers.ContentType?.MediaType ?? "application/octet-stream";

        // Content-Length (if the upstream even sends one) is advisory only — a malicious or
        // misconfigured host could omit it or lie, so the real enforcement is the read-loop cap
        // below, not this early-out. This just avoids starting the read at all for the obvious case.
        var declaredLength = response.Content.Headers.ContentLength;
        if (declaredLength is > MaxContentBytes)
        {
            throw new InvalidOperationException(
                $"Upstream image for PhotoGallery {request.Id} declared {declaredLength} bytes, exceeding the {MaxContentBytes} byte limit.");
        }

        await using var upstreamStream = await response.Content.ReadAsStreamAsync(cancellationToken);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        long totalRead = 0;
        int bytesRead;
        while ((bytesRead = await upstreamStream.ReadAsync(chunk, cancellationToken)) > 0)
        {
            totalRead += bytesRead;
            if (totalRead > MaxContentBytes)
            {
                throw new InvalidOperationException(
                    $"Upstream image for PhotoGallery {request.Id} exceeded the {MaxContentBytes} byte limit while streaming.");
            }
            await buffer.WriteAsync(chunk.AsMemory(0, bytesRead), cancellationToken);
        }

        return new PhotoGalleryImageResult(buffer.ToArray(), contentType);
    }
}
