using System.Net;
using System.Net.Sockets;

namespace Utanvega.Backend.Application.PhotoGalleries;

/// <summary>
/// #2064/#2070: the single shared SSRF guard for every place in PhotoGalleries that fetches an
/// admin-entered <see cref="Utanvega.Backend.Core.Entities.PhotoGallery.Url"/> server-side — both
/// <see cref="GetPhotoGalleryImageQuery"/>'s read-time proxy and the save-time re-host
/// (<c>PhotoGalleryUrlRehostService</c>, #2070) call <see cref="EnsureUrlIsFetchSafeAsync"/> before
/// ever handing the Url to <see cref="HttpClient"/>. Originally private to
/// <c>GetPhotoGalleryImageQueryHandler</c> (#2064); extracted here so the two fetch sites can't
/// drift out of sync with each other.
/// </summary>
public static class PhotoUrlFetchSafety
{
    /// <summary>
    /// Rejects a Url before it's ever handed to <see cref="HttpClient"/> — first on scheme
    /// (only http/https are a legitimate image fetch), then on the DNS-resolved address (rejecting
    /// loopback, RFC 1918 private, link-local, and cloud-metadata ranges). The scheme check alone
    /// isn't enough: an attacker-controlled DNS name using http/https can still resolve to an
    /// internal address, so the resolved address itself must also be checked.
    /// </summary>
    public static async Task EnsureUrlIsFetchSafeAsync(string url, Guid photoGalleryId, CancellationToken cancellationToken)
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
