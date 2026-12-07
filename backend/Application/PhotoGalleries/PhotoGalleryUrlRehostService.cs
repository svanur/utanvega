using Utanvega.Backend.Core.Services;

namespace Utanvega.Backend.Application.PhotoGalleries;

/// <summary>
/// Re-hosts a <see cref="Utanvega.Backend.Core.Entities.PhotoGallery.Url"/> into our own storage at
/// save time (#2070) — admin-entered PhotoGallery URLs point at an external host (e.g.
/// sportmyndir.is), and re-hosting on write means the public page and the read-time image proxy
/// (<see cref="GetPhotoGalleryImageQuery"/>) no longer depend on that host's availability/CORS
/// posture for every future view.
///
/// <see cref="RehostAsync"/> never throws: any failure along the way — SSRF rejection, a network
/// error, an oversized/non-image response, or a storage upload failure — is caught and logged, and
/// the original <paramref name="url"/> is returned unchanged. A re-host failure must never block a
/// PhotoGallery save (#2070 acceptance criteria).
/// </summary>
public interface IPhotoGalleryUrlRehostService
{
    Task<string> RehostAsync(string url, Guid photoGalleryId, CancellationToken cancellationToken = default);
}

public class PhotoGalleryUrlRehostService : IPhotoGalleryUrlRehostService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IPhotoStorage _photoStorage;
    private readonly ILogger<PhotoGalleryUrlRehostService> _logger;

    public PhotoGalleryUrlRehostService(
        IHttpClientFactory httpClientFactory, IPhotoStorage photoStorage, ILogger<PhotoGalleryUrlRehostService> logger)
    {
        _httpClientFactory = httpClientFactory;
        _photoStorage = photoStorage;
        _logger = logger;
    }

    public async Task<string> RehostAsync(string url, Guid photoGalleryId, CancellationToken cancellationToken = default)
    {
        try
        {
            // Same SSRF guard the read-time proxy uses (#2064) — the admin-entered Url is just as
            // untrusted here as it is at read time.
            await PhotoUrlFetchSafety.EnsureUrlIsFetchSafeAsync(url, photoGalleryId, cancellationToken);

            // Reuses the "PhotoGalleryImage" client (Program.cs) — same 15s timeout and
            // AllowAutoRedirect=false configuration the read-time proxy relies on, so this fetch
            // can't behave more permissively than that one.
            var client = _httpClientFactory.CreateClient("PhotoGalleryImage");
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeoutCts.CancelAfter(client.Timeout);

            var fetched = await BoundedUrlFetcher.FetchAsync(client, url, photoGalleryId, timeoutCts.Token);
            var fileName = $"{photoGalleryId:N}{ExtensionFor(fetched.ContentType)}";

            return await _photoStorage.UploadAsync(fetched.Content, fetched.ContentType, fileName, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            // Deliberately broad: a save must never fail because the re-host did. This covers the
            // SSRF guard's InvalidOperationException, BoundedUrlFetcher's fetch/size/redirect
            // failures, network-level HttpRequestException, the timeoutCts firing
            // (OperationCanceledException while the caller itself didn't cancel), and IPhotoStorage
            // upload failures alike.
            _logger.LogWarning(ex,
                "Failed to re-host PhotoGallery {PhotoGalleryId}'s Url {Url} — keeping the original.",
                photoGalleryId, url);
            return url;
        }
    }

    private static string ExtensionFor(string contentType) => contentType switch
    {
        "image/jpeg" => ".jpg",
        "image/png" => ".png",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        "image/avif" => ".avif",
        _ => string.Empty,
    };
}
