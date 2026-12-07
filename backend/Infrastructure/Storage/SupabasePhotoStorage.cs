using System.Net.Http.Headers;
using Utanvega.Backend.Core.Services;

namespace Utanvega.Backend.Infrastructure.Storage;

/// <summary>
/// Supabase Storage-backed <see cref="IPhotoStorage"/> (#2070). #2065's SPIKE recommended Supabase
/// Storage as the lowest-new-dependency choice, since the project already runs on Supabase for
/// auth/Postgres. There is no official Supabase .NET storage SDK, so this talks to Supabase
/// Storage's plain REST API directly via its own typed <see cref="HttpClient"/> — the same shape
/// <c>ResendEmailService</c> uses for <see cref="IEmailService"/>/Resend.
///
/// Configuration (distinct from SUPABASE_URL/SUPABASE_JWT_SECRET, which are auth-only and must not
/// be reused here — see #2070):
/// <list type="bullet">
/// <item><c>SupabaseStorage:Url</c> — the Supabase project's base URL, e.g. https://xxxx.supabase.co</item>
/// <item><c>SupabaseStorage:ServiceRoleKey</c> — a service-role key with storage write access
/// (bypasses RLS — never the anon key, never exposed to the frontend/admin)</item>
/// <item><c>SupabaseStorage:Bucket</c> — the bucket uploads land in; must already exist and be
/// public so the returned URL is fetchable without auth</item>
/// </list>
/// </summary>
public class SupabasePhotoStorage : IPhotoStorage
{
    private readonly HttpClient _http;
    private readonly string _baseUrl;
    private readonly string _bucket;
    private readonly ILogger<SupabasePhotoStorage> _logger;

    public SupabasePhotoStorage(HttpClient http, IConfiguration config, ILogger<SupabasePhotoStorage> logger)
    {
        _http = http;
        _baseUrl = (config["SupabaseStorage:Url"] ?? string.Empty).TrimEnd('/');
        _bucket = config["SupabaseStorage:Bucket"] ?? "photo-galleries";
        _logger = logger;
    }

    public async Task<string> UploadAsync(byte[] content, string contentType, string fileName, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(_baseUrl))
            throw new InvalidOperationException("SupabaseStorage:Url is not configured.");

        // Namespaced under a fresh Guid regardless of the suggested fileName, so re-hosting two
        // different PhotoGallery rows (or re-hosting the same one twice) can never collide on the
        // same storage path.
        var objectPath = $"{Guid.NewGuid():N}/{fileName}";
        var uploadUrl = $"{_baseUrl}/storage/v1/object/{_bucket}/{objectPath}";

        using var byteContent = new ByteArrayContent(content);
        byteContent.Headers.ContentType = new MediaTypeHeaderValue(contentType);

        var response = await _http.PostAsync(uploadUrl, byteContent, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            _logger.LogError("Supabase Storage upload failed {StatusCode}: {Body}", response.StatusCode, body);
            throw new InvalidOperationException($"Failed to upload photo to storage: {response.StatusCode}");
        }

        // Supabase Storage's public-object URL convention — valid as long as the bucket itself is
        // configured public; no signed-URL/expiry logic needed for this use case.
        return $"{_baseUrl}/storage/v1/object/public/{_bucket}/{objectPath}";
    }
}
