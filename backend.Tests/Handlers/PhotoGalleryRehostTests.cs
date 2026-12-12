using System.Net;
using System.Text;
using Microsoft.Extensions.Logging;
using Moq;
using Moq.Protected;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Application.PhotoGalleries;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Core.Services;

namespace Utanvega.Backend.Tests.Handlers;

/// <summary>
/// Covers #2070 — re-hosting an admin-entered PhotoGallery.Url into our own storage at save time.
/// <see cref="PhotoGalleryUrlRehostServiceTests"/> tests the orchestration (fetch -> upload ->
/// stable URL, with fall-back-to-original on any failure) in isolation; the nested
/// <see cref="CreateUpdateIntegrationTests"/> class proves the Create/Update command handlers are
/// wired to it correctly, including the "save must never fail" and "skip re-hosting an unchanged
/// Url" behaviours. See <see cref="GetPhotoGalleryImageQueryHandlerTests"/> for the pre-existing
/// read-time proxy coverage this file deliberately doesn't duplicate — the last test below only
/// adds the one #2070-specific scenario that suite didn't need: an already-own-storage Url passing
/// straight through the proxy unchanged.
/// </summary>
public class PhotoGalleryUrlRehostServiceTests
{
    private static Mock<HttpMessageHandler> MockHandlerReturning(
        HttpStatusCode statusCode, byte[] body, string contentType, long? declaredContentLength = null)
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock
            .Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() =>
            {
                var content = new ByteArrayContent(body);
                content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(contentType);
                if (declaredContentLength.HasValue)
                    content.Headers.ContentLength = declaredContentLength.Value;
                return new HttpResponseMessage { StatusCode = statusCode, Content = content };
            });
        return handlerMock;
    }

    private static IHttpClientFactory FakeFactory(HttpMessageHandler handler)
    {
        var factoryMock = new Mock<IHttpClientFactory>();
        var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(5) };
        factoryMock.Setup(f => f.CreateClient("PhotoGalleryImage")).Returns(client);
        return factoryMock.Object;
    }

    private sealed class FakePhotoStorage : IPhotoStorage
    {
        private readonly string _returnUrl;
        private readonly Exception? _throwOnUpload;

        public FakePhotoStorage(string returnUrl, Exception? throwOnUpload = null)
        {
            _returnUrl = returnUrl;
            _throwOnUpload = throwOnUpload;
        }

        public byte[]? UploadedContent { get; private set; }
        public string? UploadedContentType { get; private set; }
        public string? UploadedFileName { get; private set; }
        public int UploadCallCount { get; private set; }

        public Task<string> UploadAsync(byte[] content, string contentType, string fileName, CancellationToken cancellationToken = default)
        {
            UploadCallCount++;
            if (_throwOnUpload != null) throw _throwOnUpload;

            UploadedContent = content;
            UploadedContentType = contentType;
            UploadedFileName = fileName;
            return Task.FromResult(_returnUrl);
        }
    }

    private static PhotoGalleryUrlRehostService Service(HttpMessageHandler handler, IPhotoStorage storage) =>
        new(FakeFactory(handler), storage, new Mock<ILogger<PhotoGalleryUrlRehostService>>().Object);

    [Fact]
    public async Task RehostAsync_SuccessfulFetch_UploadsToStorage_AndReturnsStorageUrl()
    {
        var id = Guid.NewGuid();
        var body = Encoding.UTF8.GetBytes("fake-jpeg-bytes");
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, body, "image/jpeg");
        var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/abc.jpg");
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync("https://sportmyndir.is/photo.jpg", id, CancellationToken.None);

        Assert.Equal("https://proj.supabase.co/storage/v1/object/public/photo-galleries/abc.jpg", result);
        Assert.Equal(body, storage.UploadedContent);
        Assert.Equal("image/jpeg", storage.UploadedContentType);
        Assert.Contains(id.ToString("N"), storage.UploadedFileName);
        Assert.EndsWith(".jpg", storage.UploadedFileName);
    }

    [Fact]
    public async Task RehostAsync_DisallowedScheme_FallsBackToOriginalUrl_WithoutCallingStorage()
    {
        // #2064 SSRF guard rejects this before any HttpClient call — SendAsync throwing proves the
        // rejection happened first, same as GetPhotoGalleryImageQueryHandlerTests' equivalent test.
        var id = Guid.NewGuid();
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock
            .Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ThrowsAsync(new InvalidOperationException("SendAsync must not be called for a disallowed scheme."));
        var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg");
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync("ftp://sportmyndir.is/photo.jpg", id, CancellationToken.None);

        Assert.Equal("ftp://sportmyndir.is/photo.jpg", result);
        Assert.Equal(0, storage.UploadCallCount);
    }

    [Fact]
    public async Task RehostAsync_UpstreamNotFound_FallsBackToOriginalUrl()
    {
        var id = Guid.NewGuid();
        var handlerMock = MockHandlerReturning(HttpStatusCode.NotFound, [], "text/plain");
        var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg");
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync("https://sportmyndir.is/missing.jpg", id, CancellationToken.None);

        Assert.Equal("https://sportmyndir.is/missing.jpg", result);
        Assert.Equal(0, storage.UploadCallCount);
    }

    [Fact]
    public async Task RehostAsync_UpstreamDeclaresNonImageContentType_FallsBackToOriginalUrl()
    {
        // #2070 follow-up: reproduces the staging bug where an upstream mis-declared actual JPEG
        // bytes as text/plain — BoundedUrlFetcher must reject that before it ever reaches
        // IPhotoStorage.UploadAsync, or the wrong Content-Type gets baked into Supabase Storage
        // permanently (ORB then blocks it client-side forever, since Supabase sends nosniff).
        var id = Guid.NewGuid();
        var body = Encoding.UTF8.GetBytes("actually-a-jpeg-mislabelled-by-upstream");
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, body, "text/plain");
        var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg");
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync("https://sportmyndir.is/mislabelled.jpg", id, CancellationToken.None);

        Assert.Equal("https://sportmyndir.is/mislabelled.jpg", result);
        Assert.Equal(0, storage.UploadCallCount);
    }

    [Fact]
    public async Task RehostAsync_DeclaredContentLength_AboveLimit_FallsBackToOriginalUrl()
    {
        var id = Guid.NewGuid();
        var handlerMock = MockHandlerReturning(
            HttpStatusCode.OK, [1, 2, 3], "image/jpeg", declaredContentLength: 20 * 1024 * 1024);
        var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg");
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync("https://sportmyndir.is/huge.jpg", id, CancellationToken.None);

        Assert.Equal("https://sportmyndir.is/huge.jpg", result);
        Assert.Equal(0, storage.UploadCallCount);
    }

    [Theory]
    [InlineData("http://127.0.0.1/image.jpg")]
    [InlineData("http://169.254.169.254/latest/meta-data")]
    public async Task RehostAsync_PrivateOrLoopbackHost_FallsBackToOriginalUrl(string url)
    {
        var id = Guid.NewGuid();
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock
            .Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ThrowsAsync(new InvalidOperationException("SendAsync must not be called for a private/loopback host."));
        var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg");
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync(url, id, CancellationToken.None);

        Assert.Equal(url, result);
        Assert.Equal(0, storage.UploadCallCount);
    }

    [Fact]
    public async Task RehostAsync_StorageUploadFails_FallsBackToOriginalUrl()
    {
        // The fetch itself succeeds — only the IPhotoStorage.UploadAsync call fails — proving the
        // fallback covers upload failures too, not just fetch/SSRF ones.
        var id = Guid.NewGuid();
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/jpeg");
        var storage = new FakePhotoStorage(
            "https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg",
            throwOnUpload: new InvalidOperationException("Failed to upload photo to storage: 500"));
        var service = Service(handlerMock.Object, storage);

        var result = await service.RehostAsync("https://sportmyndir.is/photo.jpg", id, CancellationToken.None);

        Assert.Equal("https://sportmyndir.is/photo.jpg", result);
        Assert.Equal(1, storage.UploadCallCount);
    }

    /// <summary>
    /// Handler-level coverage proving CreatePhotoGalleryCommandHandler and
    /// UpdatePhotoGalleryCommandHandler are wired to IPhotoGalleryUrlRehostService correctly —
    /// PhotoGalleryUrlRehostServiceTests above already covers the service's own fetch/fallback
    /// logic in isolation, so these only assert the handlers persist whatever it returns (and, for
    /// Update, only call it when the Url actually changed).
    /// </summary>
    public class CreateUpdateIntegrationTests : IDisposable
    {
        private readonly TestDbContextFactory _factory = new();
        private readonly ICacheInvalidator _cacheInvalidator = new Mock<ICacheInvalidator>().Object;

        public void Dispose() => _factory.Dispose();

        private async Task<EventEdition> SeedEdition()
        {
            using var db = _factory.CreateContext();
            var ev = new Event
            {
                Name = "Test Event",
                Slug = $"test-event-{Guid.NewGuid():N}",
                Type = EventType.Race,
                Status = EventStatus.Active,
            };
            var edition = new EventEdition { EventId = ev.Id, RegistrationStatus = RegistrationStatus.NotRequired };
            db.Events.Add(ev);
            db.EventEditions.Add(edition);
            await db.SaveChangesAsync();
            edition.Event = ev;
            return edition;
        }

        [Fact]
        public async Task Create_PhotoGallery_RehostsExternalUrl_ToStorageUrl()
        {
            var edition = await SeedEdition();
            var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/jpeg");
            var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/new.jpg");
            var rehostService = Service(handlerMock.Object, storage);

            using var ctx = _factory.CreateContext();
            var handler = new CreatePhotoGalleryCommandHandler(ctx, _cacheInvalidator, rehostService);

            var id = await handler.Handle(new CreatePhotoGalleryCommand(
                EventEditionId: edition.Id,
                Url: "https://sportmyndir.is/original.jpg",
                PhotographerId: null,
                Title: null
            ), CancellationToken.None);

            using var verifyCtx = _factory.CreateContext();
            var gallery = await verifyCtx.PhotoGalleries.FindAsync(id);
            Assert.NotNull(gallery);
            Assert.Equal("https://proj.supabase.co/storage/v1/object/public/photo-galleries/new.jpg", gallery!.Url);
        }

        [Fact]
        public async Task Create_PhotoGallery_RehostFetchFailure_StillSaves_WithOriginalUrl()
        {
            var edition = await SeedEdition();
            var handlerMock = MockHandlerReturning(HttpStatusCode.InternalServerError, [], "text/plain");
            var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/unused.jpg");
            var rehostService = Service(handlerMock.Object, storage);

            using var ctx = _factory.CreateContext();
            var handler = new CreatePhotoGalleryCommandHandler(ctx, _cacheInvalidator, rehostService);

            var id = await handler.Handle(new CreatePhotoGalleryCommand(
                EventEditionId: edition.Id,
                Url: "https://sportmyndir.is/original.jpg",
                PhotographerId: null,
                Title: null
            ), CancellationToken.None);

            using var verifyCtx = _factory.CreateContext();
            var gallery = await verifyCtx.PhotoGalleries.FindAsync(id);
            Assert.NotNull(gallery);
            Assert.Equal("https://sportmyndir.is/original.jpg", gallery!.Url);
        }

        [Fact]
        public async Task Update_PhotoGallery_UrlChanged_RehostsNewUrl()
        {
            var edition = await SeedEdition();
            var passthrough = new Mock<IPhotoGalleryUrlRehostService>();
            passthrough
                .Setup(r => r.RehostAsync(It.IsAny<string>(), It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync((string url, Guid _, CancellationToken _) => url);

            Guid galleryId;
            using (var ctx = _factory.CreateContext())
            {
                var createHandler = new CreatePhotoGalleryCommandHandler(ctx, _cacheInvalidator, passthrough.Object);
                galleryId = await createHandler.Handle(new CreatePhotoGalleryCommand(
                    EventEditionId: edition.Id, Url: "https://sportmyndir.is/old.jpg",
                    PhotographerId: null, Title: null
                ), CancellationToken.None);
            }

            var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/png");
            var storage = new FakePhotoStorage("https://proj.supabase.co/storage/v1/object/public/photo-galleries/updated.png");
            var rehostService = Service(handlerMock.Object, storage);

            using (var ctx = _factory.CreateContext())
            {
                var updateHandler = new UpdatePhotoGalleryCommandHandler(ctx, _cacheInvalidator, rehostService);
                var success = await updateHandler.Handle(new UpdatePhotoGalleryCommand(
                    Id: galleryId, Url: "https://sportmyndir.is/new.jpg",
                    PhotographerId: null, Title: null
                ), CancellationToken.None);
                Assert.True(success);
            }

            using var verifyCtx = _factory.CreateContext();
            var gallery = await verifyCtx.PhotoGalleries.FindAsync(galleryId);
            Assert.NotNull(gallery);
            Assert.Equal("https://proj.supabase.co/storage/v1/object/public/photo-galleries/updated.png", gallery!.Url);
        }

        [Fact]
        public async Task Update_PhotoGallery_UrlUnchanged_DoesNotCallRehostService()
        {
            // Re-submitting the same Url on an unrelated field edit (e.g. Title) must not re-fetch
            // and re-upload it — this also protects an already-own-storage Url from being
            // needlessly re-hosted through itself on every save.
            var edition = await SeedEdition();
            var passthrough = new Mock<IPhotoGalleryUrlRehostService>();
            passthrough
                .Setup(r => r.RehostAsync(It.IsAny<string>(), It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync((string url, Guid _, CancellationToken _) => url);

            Guid galleryId;
            using (var ctx = _factory.CreateContext())
            {
                var createHandler = new CreatePhotoGalleryCommandHandler(ctx, _cacheInvalidator, passthrough.Object);
                galleryId = await createHandler.Handle(new CreatePhotoGalleryCommand(
                    EventEditionId: edition.Id,
                    Url: "https://proj.supabase.co/storage/v1/object/public/photo-galleries/already-hosted.jpg",
                    PhotographerId: null, Title: "Old title"
                ), CancellationToken.None);
            }
            passthrough.Invocations.Clear();

            using (var ctx = _factory.CreateContext())
            {
                var updateHandler = new UpdatePhotoGalleryCommandHandler(ctx, _cacheInvalidator, passthrough.Object);
                await updateHandler.Handle(new UpdatePhotoGalleryCommand(
                    Id: galleryId,
                    Url: "https://proj.supabase.co/storage/v1/object/public/photo-galleries/already-hosted.jpg",
                    PhotographerId: null, Title: "New title"
                ), CancellationToken.None);
            }

            passthrough.Verify(
                r => r.RehostAsync(It.IsAny<string>(), It.IsAny<Guid>(), It.IsAny<CancellationToken>()), Times.Never);

            using var verifyCtx = _factory.CreateContext();
            var gallery = await verifyCtx.PhotoGalleries.FindAsync(galleryId);
            Assert.Equal("New title", gallery!.Title);
            Assert.Equal("https://proj.supabase.co/storage/v1/object/public/photo-galleries/already-hosted.jpg", gallery.Url);
        }
    }

    /// <summary>
    /// #2070 acceptance: a PhotoGallery row already pointing at our own storage still works through
    /// the unchanged read-time proxy — the proxy has no "is this already ours" special case, it
    /// simply fetches whatever Url is stored, so an own-storage Url is just as fetchable as an
    /// external one.
    /// </summary>
    public class ProxyPassThroughTests : IDisposable
    {
        private readonly TestDbContextFactory _factory = new();

        public void Dispose() => _factory.Dispose();

        private async Task<Guid> SeedGalleryAsync(string url)
        {
            using var db = _factory.CreateContext();
            var ev = new Event
            {
                Name = "Test Event", Slug = $"test-event-{Guid.NewGuid():N}",
                Type = EventType.Race, Status = EventStatus.Active,
            };
            var edition = new EventEdition { EventId = ev.Id, RegistrationStatus = RegistrationStatus.NotRequired };
            db.Events.Add(ev);
            db.EventEditions.Add(edition);
            await db.SaveChangesAsync();

            var gallery = new PhotoGallery { EventEditionId = edition.Id, Url = url };
            db.PhotoGalleries.Add(gallery);
            await db.SaveChangesAsync();
            return gallery.Id;
        }

        [Fact]
        public async Task AlreadyOwnStorageUrl_StillServedByProxy_Unchanged()
        {
            // A real, publicly-resolvable hostname (so PhotoUrlFetchSafety's DNS/private-address
            // check actually passes in this test run) standing in for our own storage host — the
            // proxy has no special case for "is this already ours", so any resolvable http(s) host
            // exercises the same pass-through code path a real Supabase Storage URL would.
            var id = await SeedGalleryAsync("https://example.com/storage/v1/object/public/photo-galleries/already-hosted.jpg");
            var body = Encoding.UTF8.GetBytes("already-hosted-bytes");
            var handlerMock = MockHandlerReturning(HttpStatusCode.OK, body, "image/jpeg");

            using var ctx = _factory.CreateContext();
            var handler = new GetPhotoGalleryImageQueryHandler(ctx, FakeFactory(handlerMock.Object));

            var result = await handler.Handle(new GetPhotoGalleryImageQuery(id), CancellationToken.None);

            Assert.NotNull(result);
            Assert.Equal(body, result!.Content);
            Assert.Equal("image/jpeg", result.ContentType);
        }
    }
}
