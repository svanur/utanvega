using System.Net;

namespace Utanvega.Backend.Application.PhotoGalleries;

public sealed record FetchedImage(byte[] Content, string ContentType);

/// <summary>
/// #2070: the shared bounded/streamed/redirect-capped fetch of an admin-entered
/// <see cref="Utanvega.Backend.Core.Entities.PhotoGallery.Url"/> — used by both
/// <see cref="GetPhotoGalleryImageQuery"/>'s read-time proxy and the save-time re-host
/// (<c>PhotoGalleryUrlRehostService</c>). Extracted from <c>GetPhotoGalleryImageQueryHandler</c>
/// (originally #2063/#2064) so the two fetch sites share one implementation instead of two that can
/// silently drift apart.
///
/// The caller is responsible for validating <paramref name="url"/> itself via
/// <see cref="PhotoUrlFetchSafety.EnsureUrlIsFetchSafeAsync"/> before calling
/// <see cref="FetchAsync"/> — this method re-validates only the targets of any redirects it follows.
/// </summary>
public static class BoundedUrlFetcher
{
    // Bounds the server-initiated fetch of a third-party URL — this proxies/re-hosts from arbitrary
    // upstream photo hosts, so an unbounded read could be used to exhaust memory on a single
    // request. 15 MB comfortably covers a full-res event photo while staying well short of
    // anything resembling a DoS vector.
    public const long MaxContentBytes = 15 * 1024 * 1024;

    // #2064: caps the hand-rolled redirect-following loop below (callers use a client with
    // AllowAutoRedirect=false) — bounds how many hops a malicious or misconfigured upstream can
    // force before this is treated as a fetch failure, mirroring why browsers/HttpClient itself
    // cap auto-redirects rather than following forever.
    public const int MaxRedirectHops = 5;

    public static async Task<FetchedImage> FetchAsync(
        HttpClient client, string url, Guid photoGalleryId, CancellationToken cancellationToken)
    {
        // #2064: the caller's client has AllowAutoRedirect=false — redirects are followed by hand,
        // one hop at a time, so each hop's target goes through the same
        // EnsureUrlIsFetchSafeAsync check as the original Url before it's ever fetched. Without
        // this, the scheme/host check on the original Url would be a no-op: an attacker-controlled
        // upstream could pass it on the first request, then 302 straight to a private or
        // cloud-metadata address, and the framework's default auto-redirect would follow it without
        // this ever seeing — let alone validating — the real target.
        var currentUrl = url;
        HttpResponseMessage response;
        for (var hop = 0; ; hop++)
        {
            response = await client.GetAsync(currentUrl, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (!IsRedirectStatusCode(response.StatusCode)) break;

            using (response)
            {
                if (hop >= MaxRedirectHops)
                {
                    throw new InvalidOperationException(
                        $"Upstream image fetch for PhotoGallery {photoGalleryId} exceeded {MaxRedirectHops} redirects.");
                }

                var location = response.Headers.Location ?? throw new InvalidOperationException(
                    $"Upstream image fetch for PhotoGallery {photoGalleryId} redirected " +
                    $"({(int)response.StatusCode}) without a Location header.");

                currentUrl = new Uri(new Uri(currentUrl), location).ToString();
            }

            await PhotoUrlFetchSafety.EnsureUrlIsFetchSafeAsync(currentUrl, photoGalleryId, cancellationToken);
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException(
                    $"Upstream image fetch for PhotoGallery {photoGalleryId} failed with status {(int)response.StatusCode}.");
            }

            var contentType = response.Content.Headers.ContentType?.MediaType ?? "application/octet-stream";

            // #2070 follow-up: reject anything the upstream doesn't declare as image/* before a
            // single byte is uploaded to Supabase Storage. Reproduced live on staging: an upstream
            // sent Content-Type: text/plain for an actual JPEG, PhotoGalleryUrlRehostService stored
            // that declared type as the object's permanent Content-Type, and Supabase Storage's
            // X-Content-Type-Options: nosniff then stops Chrome from MIME-sniffing past it — ORB
            // blocks the response and the image renders as broken, permanently, until re-uploaded.
            // A declared-MIME-type allow-list check is the chosen bar here rather than sniffing the
            // first bytes against known image signatures: this fetch is already bounded/capped
            // upstream of this point and callers (PhotoGalleryUrlRehostService, and transitively
            // SupabasePhotoStorage) only ever need a well-formed Content-Type to store/serve the
            // bytes correctly, not proof the bytes are a specific decodable format — magic-byte
            // sniffing would add complexity for attacks (a mislabelled-but-still-image upload) this
            // method doesn't need to defend against. Thrown as the same InvalidOperationException
            // used for the other upstream-failure cases above/below, so both callers' existing
            // handling (502 for the read-time proxy, fall-back-to-original-Url for the save-time
            // re-host) applies to this case automatically.
            if (!contentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException(
                    $"Upstream image fetch for PhotoGallery {photoGalleryId} declared non-image Content-Type '{contentType}'.");
            }

            // Content-Length (if the upstream even sends one) is advisory only — a malicious or
            // misconfigured host could omit it or lie, so the real enforcement is the read-loop cap
            // below, not this early-out. This just avoids starting the read at all for the obvious case.
            var declaredLength = response.Content.Headers.ContentLength;
            if (declaredLength is > MaxContentBytes)
            {
                throw new InvalidOperationException(
                    $"Upstream image for PhotoGallery {photoGalleryId} declared {declaredLength} bytes, exceeding the {MaxContentBytes} byte limit.");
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
                        $"Upstream image for PhotoGallery {photoGalleryId} exceeded the {MaxContentBytes} byte limit while streaming.");
                }
                await buffer.WriteAsync(chunk.AsMemory(0, bytesRead), cancellationToken);
            }

            return new FetchedImage(buffer.ToArray(), contentType);
        }
    }

    /// <summary>
    /// #2064: the redirect statuses the hand-rolled loop above follows itself (the caller's client
    /// has AllowAutoRedirect=false) — the standard HTTP redirect codes that carry a Location header,
    /// deliberately excluding 300 Multiple Choices, which doesn't.
    /// </summary>
    private static bool IsRedirectStatusCode(HttpStatusCode statusCode) => statusCode is
        HttpStatusCode.MovedPermanently or
        HttpStatusCode.Found or
        HttpStatusCode.SeeOther or
        HttpStatusCode.TemporaryRedirect or
        HttpStatusCode.PermanentRedirect;
}
