namespace Utanvega.Backend.Core.Services;

/// <summary>
/// Uploads already-fetched photo bytes into our own storage and returns a stable, permanent,
/// publicly fetchable URL for the result (#2070). The counterpart to <see cref="IEmailService"/>
/// for an external HTTP-based provider — this time Supabase Storage rather than Resend — backing
/// the save-time re-host of <see cref="Utanvega.Backend.Core.Entities.PhotoGallery.Url"/> so
/// admin-entered external gallery links stop depending on a third-party host's
/// availability/CORS posture.
/// </summary>
public interface IPhotoStorage
{
    /// <param name="content">The already-fetched, already-size-checked image bytes.</param>
    /// <param name="contentType">The upstream's reported MIME type, stored alongside the bytes.</param>
    /// <param name="fileName">A suggested file name (with extension); the implementation is free to
    /// namespace/rename it to avoid collisions with other uploads.</param>
    /// <returns>A stable, publicly fetchable URL pointing at the uploaded bytes in our storage.</returns>
    Task<string> UploadAsync(byte[] content, string contentType, string fileName, CancellationToken cancellationToken = default);
}
