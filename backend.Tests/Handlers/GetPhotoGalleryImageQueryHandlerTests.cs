using System.Net;
using System.Text;
using Moq;
using Moq.Protected;
using Utanvega.Backend.Application.PhotoGalleries;
using Utanvega.Backend.Core.Entities;

namespace Utanvega.Backend.Tests.Handlers;

/// <summary>
/// Covers <see cref="GetPhotoGalleryImageQueryHandler"/> (#2060) in isolation — the server-side
/// proxy fetch backing the admin Social Media background picker. See
/// <see cref="Endpoints.PhotoGalleryImageEndpointTests"/> for the endpoint-level 404/502 mapping and
/// the cache-hit-across-two-requests proof (that one needs the real CachingBehavior pipeline, which
/// only a full <c>TestWebApplicationFactory</c> run exercises).
/// </summary>
public class GetPhotoGalleryImageQueryHandlerTests : IDisposable
{
    private readonly TestDbContextFactory _factory;

    public GetPhotoGalleryImageQueryHandlerTests()
    {
        _factory = new TestDbContextFactory();
    }

    public void Dispose() => _factory.Dispose();

    private async Task<Guid> SeedGalleryAsync(string url = "https://sportmyndir.is/photo.jpg")
    {
        using var db = _factory.CreateContext();
        var ev = new Event
        {
            Name = "Test Event",
            Slug = $"test-event-{Guid.NewGuid():N}",
            Type = EventType.Race,
            Status = EventStatus.Active,
        };
        var edition = new EventEdition
        {
            EventId = ev.Id,
            RegistrationStatus = RegistrationStatus.NotRequired,
        };
        db.Events.Add(ev);
        db.EventEditions.Add(edition);
        await db.SaveChangesAsync();

        var gallery = new PhotoGallery { EventEditionId = edition.Id, Url = url };
        db.PhotoGalleries.Add(gallery);
        await db.SaveChangesAsync();
        return gallery.Id;
    }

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
        factoryMock.Setup(f => f.CreateClient("PhotoGalleryImage")).Returns(new HttpClient(handler));
        return factoryMock.Object;
    }

    [Fact]
    public async Task UnknownId_ReturnsNull_WithoutCallingUpstream()
    {
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/jpeg");
        using var ctx = _factory.CreateContext();
        var handler = new GetPhotoGalleryImageQueryHandler(ctx, FakeFactory(handlerMock.Object));

        var result = await handler.Handle(new GetPhotoGalleryImageQuery(Guid.NewGuid()), CancellationToken.None);

        Assert.Null(result);
        handlerMock.Protected().Verify("SendAsync", Times.Never(), ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>());
    }

    [Fact]
    public async Task KnownId_ReturnsUpstreamBytes_AndContentType()
    {
        var id = await SeedGalleryAsync();
        byte[] body = Encoding.UTF8.GetBytes("fake-jpeg-bytes");
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, body, "image/jpeg");

        using var ctx = _factory.CreateContext();
        var handler = new GetPhotoGalleryImageQueryHandler(ctx, FakeFactory(handlerMock.Object));

        var result = await handler.Handle(new GetPhotoGalleryImageQuery(id), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(body, result!.Content);
        Assert.Equal("image/jpeg", result.ContentType);
    }

    [Fact]
    public async Task UpstreamNonSuccessStatus_Throws()
    {
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerReturning(HttpStatusCode.NotFound, [], "text/plain");

        using var ctx = _factory.CreateContext();
        var handler = new GetPhotoGalleryImageQueryHandler(ctx, FakeFactory(handlerMock.Object));

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => handler.Handle(new GetPhotoGalleryImageQuery(id), CancellationToken.None));
    }

    [Fact]
    public async Task DeclaredContentLength_AboveLimit_Throws_WithoutReadingBody()
    {
        // Content-Length lies above the 15 MB cap — the handler must reject on the header alone,
        // never buffering a body that size just to discover it's too big.
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerReturning(
            HttpStatusCode.OK, [1, 2, 3], "image/jpeg", declaredContentLength: 20 * 1024 * 1024);

        using var ctx = _factory.CreateContext();
        var handler = new GetPhotoGalleryImageQueryHandler(ctx, FakeFactory(handlerMock.Object));

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => handler.Handle(new GetPhotoGalleryImageQuery(id), CancellationToken.None));
    }

    /// <summary>
    /// Wraps a seekable stream but reports <see cref="CanSeek"/> false — defeats
    /// <c>StreamContent</c>'s/<c>HttpContentHeaders</c>'s lazy <c>TryComputeLength</c>, which would
    /// otherwise read the inner stream's <c>Length</c> and populate <c>Content-Length</c> for us,
    /// defeating the point of this test (proving the read-loop cap catches an oversized body when
    /// no declared length is available at all).
    /// </summary>
    private sealed class NonSeekableStream(Stream inner) : Stream
    {
        public override bool CanRead => inner.CanRead;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => inner.Position; set => throw new NotSupportedException(); }
        public override void Flush() => inner.Flush();
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    [Fact]
    public async Task ActualBodySize_AboveLimit_Throws_EvenWithoutContentLengthHeader()
    {
        // A non-seekable stream means HttpContentHeaders can't lazily compute Content-Length from
        // it, so the declared-length early-out genuinely can't fire here — only the read-loop cap
        // (the real enforcement this test is after) can catch the oversized body.
        var id = await SeedGalleryAsync();
        var oversized = new byte[16 * 1024 * 1024];

        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock
            .Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() =>
            {
                var content = new StreamContent(new NonSeekableStream(new MemoryStream(oversized)));
                content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("image/jpeg");
                return new HttpResponseMessage { StatusCode = HttpStatusCode.OK, Content = content };
            });

        using var ctx = _factory.CreateContext();
        var handler = new GetPhotoGalleryImageQueryHandler(ctx, FakeFactory(handlerMock.Object));

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => handler.Handle(new GetPhotoGalleryImageQuery(id), CancellationToken.None));
    }

    [Fact]
    public void Query_CacheKey_IsScopedById()
    {
        var idA = Guid.NewGuid();
        var idB = Guid.NewGuid();

        var queryA = new GetPhotoGalleryImageQuery(idA);
        var queryB = new GetPhotoGalleryImageQuery(idB);

        Assert.NotEqual(queryA.CacheKey, queryB.CacheKey);
        Assert.Equal(queryA.CacheKey, new GetPhotoGalleryImageQuery(idA).CacheKey);
        Assert.True(queryA.CacheDuration > TimeSpan.Zero);
    }
}
