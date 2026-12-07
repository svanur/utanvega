using System.Net;
using System.Net.Sockets;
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
    // Bounds the server-initiated fetch of a third-party URL — this is a proxy for arbitrary
    // upstream photo hosts, so an unbounded read could be used to exhaust memory on a single
    // request. 15 MB comfortably covers a full-res event photo while staying well short of
    // anything resembling a DoS vector.
    private const long MaxContentBytes = 15 * 1024 * 1024;

    // #2064: caps the hand-rolled redirect-following loop below (the "PhotoGalleryImage" client has
    // AllowAutoRedirect=false) — bounds how many hops a malicious or misconfigured upstream can
    // force before this is treated as a fetch failure, mirroring why browsers/HttpClient itself
    // cap auto-redirects rather than following forever.
    private const int MaxRedirectHops = 5;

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
        await EnsureUrlIsFetchSafeAsync(url, request.Id, cancellationToken);

        var client = _httpClientFactory.CreateClient("PhotoGalleryImage");

        // #2063: a linked CancellationTokenSource lets a genuine upstream timeout (the
        // "PhotoGalleryImage" client's own configured Timeout firing) be told apart from the
        // caller aborting (cancellationToken itself being cancelled) — both would otherwise
        // surface as the same TaskCanceledException. CancelAfter mirrors the client's own
        // Timeout rather than a second hardcoded duration, so the two can't drift apart.
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(client.Timeout);
        var upstreamToken = timeoutCts.Token;

        try
        {
            // #2064: the "PhotoGalleryImage" client has AllowAutoRedirect=false (Program.cs) —
            // redirects are followed by hand, one hop at a time, so each hop's target goes through
            // the same EnsureUrlIsFetchSafeAsync check as the original Url before it's ever fetched.
            // Without this, the scheme/host check above would be a no-op: an attacker-controlled
            // upstream could pass it on the first request, then 302 straight to a private or
            // cloud-metadata address, and the framework's default auto-redirect would follow it
            // without this handler ever seeing — let alone validating — the real target.
            var currentUrl = url;
            HttpResponseMessage response;
            for (var hop = 0; ; hop++)
            {
                response = await client.GetAsync(currentUrl, HttpCompletionOption.ResponseHeadersRead, upstreamToken);
                if (!IsRedirectStatusCode(response.StatusCode)) break;

                using (response)
                {
                    if (hop >= MaxRedirectHops)
                    {
                        throw new InvalidOperationException(
                            $"Upstream image fetch for PhotoGallery {request.Id} exceeded {MaxRedirectHops} redirects.");
                    }

                    var location = response.Headers.Location ?? throw new InvalidOperationException(
                        $"Upstream image fetch for PhotoGallery {request.Id} redirected " +
                        $"({(int)response.StatusCode}) without a Location header.");

                    currentUrl = new Uri(new Uri(currentUrl), location).ToString();
                }

                await EnsureUrlIsFetchSafeAsync(currentUrl, request.Id, upstreamToken);
            }

            using (response)
            {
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

                await using var upstreamStream = await response.Content.ReadAsStreamAsync(upstreamToken);
                using var buffer = new MemoryStream();
                var chunk = new byte[81920];
                long totalRead = 0;
                int bytesRead;
                while ((bytesRead = await upstreamStream.ReadAsync(chunk, upstreamToken)) > 0)
                {
                    totalRead += bytesRead;
                    if (totalRead > MaxContentBytes)
                    {
                        throw new InvalidOperationException(
                            $"Upstream image for PhotoGallery {request.Id} exceeded the {MaxContentBytes} byte limit while streaming.");
                    }
                    await buffer.WriteAsync(chunk.AsMemory(0, bytesRead), upstreamToken);
                }

                return new PhotoGalleryImageResult(buffer.ToArray(), contentType);
            }
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            // timeoutCts fired on its own CancelAfter deadline, not because the caller cancelled
            // — i.e. the upstream host itself was too slow. Reported as a distinct exception type
            // so the endpoint can log-and-502 this case without conflating it with a client abort.
            throw new UpstreamImageTimeoutException(request.Id, client.Timeout);
        }
    }

    /// <summary>
    /// #2064: rejects a <see cref="PhotoGallery.Url"/> before it's ever handed to <c>HttpClient</c> —
    /// first on scheme (only http/https are a legitimate image fetch), then on the DNS-resolved
    /// address (rejecting loopback, RFC 1918 private, link-local, and cloud-metadata ranges). The
    /// scheme check alone isn't enough: an attacker-controlled DNS name using http/https can still
    /// resolve to an internal address, so the resolved address itself must also be checked.
    /// </summary>
    private static async Task EnsureUrlIsFetchSafeAsync(string url, Guid photoGalleryId, CancellationToken cancellationToken)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new InvalidOperationException(
                $"PhotoGallery {photoGalleryId} has a Url with a disallowed scheme — only http/https are fetched.");
        }

        IPAddress[] addresses;
        try
        {
            // Resolves even a literal IP host (e.g. "http://169.254.169.254/...") without an actual
            // DNS round-trip — Dns.GetHostAddressesAsync short-circuits to the parsed address.
            addresses = await Dns.GetHostAddressesAsync(uri.Host, cancellationToken);
        }
        catch (Exception ex) when (ex is SocketException or ArgumentException)
        {
            throw new InvalidOperationException(
                $"PhotoGallery {photoGalleryId}'s Url host could not be resolved.", ex);
        }

        if (addresses.Any(IsPrivateOrReservedAddress))
        {
            throw new InvalidOperationException(
                $"PhotoGallery {photoGalleryId}'s Url resolves to a private, loopback, link-local, or " +
                "cloud-metadata address — refusing to fetch it.");
        }
    }

    /// <summary>
    /// #2064: the redirect statuses the hand-rolled loop in <see cref="Handle"/> follows itself
    /// (the "PhotoGalleryImage" client has AllowAutoRedirect=false) — the standard HTTP redirect
    /// codes that carry a Location header, deliberately excluding 300 Multiple Choices, which
    /// doesn't.
    /// </summary>
    private static bool IsRedirectStatusCode(HttpStatusCode statusCode) => statusCode is
        HttpStatusCode.MovedPermanently or
        HttpStatusCode.Found or
        HttpStatusCode.SeeOther or
        HttpStatusCode.TemporaryRedirect or
        HttpStatusCode.PermanentRedirect;

    /// <summary>
    /// True for loopback, RFC 1918 private IPv4, IPv4/IPv6 link-local (which includes the
    /// 169.254.169.254 cloud-metadata address), and IPv6 unique local addresses (fc00::/7 — the v6
    /// equivalent of RFC 1918 space).
    /// </summary>
    private static bool IsPrivateOrReservedAddress(IPAddress address)
    {
        if (IPAddress.IsLoopback(address)) return true;

        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();

        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = address.GetAddressBytes();
            if (b[0] == 10) return true;                                   // 10.0.0.0/8
            if (b[0] == 172 && b[1] is >= 16 and <= 31) return true;       // 172.16.0.0/12
            if (b[0] == 192 && b[1] == 168) return true;                   // 192.168.0.0/16
            if (b[0] == 169 && b[1] == 254) return true;                   // 169.254.0.0/16 (incl. cloud metadata)
            return false;
        }

        if (address.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (address.IsIPv6LinkLocal) return true;
            var b = address.GetAddressBytes();
            if ((b[0] & 0xfe) == 0xfc) return true;                        // fc00::/7 (unique local)
            return false;
        }

        return false;
    }
}
