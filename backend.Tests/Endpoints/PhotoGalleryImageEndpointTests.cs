using System.Net;
using System.Net.Http.Headers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using Moq;
using Moq.Protected;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Tests.WebHost;

namespace Utanvega.Backend.Tests.Endpoints;

/// <summary>
/// Endpoint-level tests for <c>GET /api/v1/media/photo-galleries/{id}/image</c> (#2060, moved off
/// the <c>/api/v1/admin/</c> prefix in #2062 since it's deliberately unauthenticated unlike every
/// sibling admin PhotoGallery route) — the server-side proxy backing the Social Media background
/// picker's canvas load, so it works against PhotoGallery rows whose Url has no
/// Access-Control-Allow-Origin (e.g. sportmyndir.is).
///
/// Goes through the real pipeline via <see cref="TestWebApplicationFactory"/>, replacing only the
/// "PhotoGalleryImage" named <see cref="HttpClient"/> with one backed by a mocked
/// <see cref="HttpMessageHandler"/> — the same technique <c>NewsletterEndpointTests</c> uses for
/// "MailerLite". Unlike <c>GetPhotoGalleryImageQueryHandlerTests</c> (handler in isolation), this is
/// the only place that proves two things that need the *endpoint* and the real MediatR pipeline:
/// the 404-vs-502 status mapping, and that <c>CachingBehavior</c> (registered as an open generic in
/// Program.cs) actually serves a second request for the same id without hitting the upstream host
/// again.
/// </summary>
[Collection(TestWebApplicationFactoryCollection.Name)]
public class PhotoGalleryImageEndpointTests : IDisposable
{
    private readonly TestWebApplicationFactory _factory = new();

    public void Dispose() => _factory.Dispose();

    private async Task<Guid> SeedGalleryAsync(string url = "https://sportmyndir.is/photo.jpg")
    {
        using var db = _factory.CreateDbContext();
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

    private static Mock<HttpMessageHandler> MockHandlerReturning(HttpStatusCode statusCode, byte[] body, string contentType)
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock
            .Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() =>
            {
                var content = new ByteArrayContent(body);
                content.Headers.ContentType = new MediaTypeHeaderValue(contentType);
                return new HttpResponseMessage { StatusCode = statusCode, Content = content };
            });
        return handlerMock;
    }

    private HttpClient CreateClientWithUpstreamBackedBy(HttpMessageHandler handler)
    {
        // Overrides only the "PhotoGalleryImage" named client's transport, via the same
        // HttpClientFactoryOptions hook AddHttpClient(name) itself configures — every other named
        // client (OpenMeteo, MailerLite, the email sender) keeps talking through the real
        // IHttpClientFactory untouched, unlike swapping the whole factory for a mock.
        var factory = _factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.Configure<HttpClientFactoryOptions>("PhotoGalleryImage", options =>
            {
                options.HttpMessageHandlerBuilderActions.Add(b => b.PrimaryHandler = handler);
            });
        }));

        return factory.CreateClient();
    }

    [Fact]
    public async Task UnknownId_Returns404()
    {
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/jpeg");
        var client = CreateClientWithUpstreamBackedBy(handlerMock.Object);

        var response = await client.GetAsync($"/api/v1/media/photo-galleries/{Guid.NewGuid()}/image");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        handlerMock.Protected().Verify("SendAsync", Times.Never(), ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>());
    }

    [Fact]
    public async Task UpstreamFetchFailure_Returns502_NotRaw500()
    {
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerReturning(HttpStatusCode.InternalServerError, [], "text/plain");
        var client = CreateClientWithUpstreamBackedBy(handlerMock.Object);

        var response = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
    }

    [Fact]
    public async Task KnownId_Returns200_WithUpstreamBytesAndContentType()
    {
        var id = await SeedGalleryAsync();
        byte[] body = [0xFF, 0xD8, 0xFF, 0xE0]; // JPEG magic bytes — contents don't need to be a
        // real decodable image for this test, just distinguishable bytes to assert on.
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, body, "image/jpeg");
        var client = CreateClientWithUpstreamBackedBy(handlerMock.Object);

        var response = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/jpeg", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(body, await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task SameId_RequestedTwice_SecondRequestServedFromCache_UpstreamFetchedOnce()
    {
        // #2060 acceptance criterion: a repeat request for the same gallery id must not re-fetch
        // sportmyndir.is — proven here via the real CachingBehavior pipeline (registered in
        // Program.cs), not a mock of it.
        var id = await SeedGalleryAsync();
        byte[] body = [1, 2, 3, 4];
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, body, "image/jpeg");
        var client = CreateClientWithUpstreamBackedBy(handlerMock.Object);

        var first = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");
        var second = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");

        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.Equal(body, await second.Content.ReadAsByteArrayAsync());
        handlerMock.Protected().Verify("SendAsync", Times.Once(), ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>());
    }

    [Fact]
    public async Task Response_CarriesCacheControlHeader()
    {
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/jpeg");
        var client = CreateClientWithUpstreamBackedBy(handlerMock.Object);

        var response = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");

        Assert.NotNull(response.Headers.CacheControl);
        Assert.True(response.Headers.CacheControl!.Public);
    }

    /// <summary>
    /// A handler that never completes on its own — only cancellation of the token it's handed
    /// ends it. Shared by the two #2063 tests below, which differ only in which side (the
    /// "PhotoGalleryImage" client's own Timeout, vs. the caller cancelling) fires first.
    /// </summary>
    private static Mock<HttpMessageHandler> MockHandlerHangingForever()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock
            .Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .Returns<HttpRequestMessage, CancellationToken>(async (_, ct) =>
            {
                await Task.Delay(Timeout.Infinite, ct);
                throw new InvalidOperationException("Unreachable — Task.Delay(Infinite, ct) only returns via cancellation.");
            });
        return handlerMock;
    }

    private HttpClient CreateClientWithUpstreamTimingOut(HttpMessageHandler handler, TimeSpan clientTimeout)
    {
        // Same technique as CreateClientWithUpstreamBackedBy, plus an override of the
        // "PhotoGalleryImage" client's 15s production Timeout (Program.cs) down to something a
        // test can wait out quickly. HttpClientActions entries run in registration order, so this
        // one — added after Program.cs's own AddHttpClient(...).ConfigureHttpClient(...) call —
        // wins.
        var factory = _factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.Configure<HttpClientFactoryOptions>("PhotoGalleryImage", options =>
            {
                options.HttpMessageHandlerBuilderActions.Add(b => b.PrimaryHandler = handler);
                options.HttpClientActions.Add(client => client.Timeout = clientTimeout);
            });
        }));

        return factory.CreateClient();
    }

    [Fact]
    public async Task UpstreamTimeout_Returns502_NotCallerCancellation()
    {
        // #2063 acceptance criterion: a genuine upstream timeout (the "PhotoGalleryImage"
        // client's own Timeout firing, not caller cancellation) must still result in a 502, same
        // as UpstreamFetchFailure_Returns502_NotRawStatus above.
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerHangingForever();
        var client = CreateClientWithUpstreamTimingOut(handlerMock.Object, TimeSpan.FromMilliseconds(100));

        var response = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
    }

    [Fact]
    public async Task CallerCancelsRequest_NeverSurfacesAsUpstream502()
    {
        // #2063 acceptance criterion: a client-aborted request must not be treated as an upstream
        // failure. A generous client Timeout (far longer than the cancellation below) proves it's
        // the caller's own token ending this, not the "PhotoGalleryImage" client's Timeout — the
        // test above covers that other case. The request never resolving to a 502 here proves the
        // endpoint's upstream-failure branch (the only place that calls Log.Warning for this
        // route) never runs for a client abort.
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerHangingForever();
        var client = CreateClientWithUpstreamTimingOut(handlerMock.Object, TimeSpan.FromSeconds(30));

        using var cts = new CancellationTokenSource();
        cts.CancelAfter(TimeSpan.FromMilliseconds(50));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => client.GetAsync($"/api/v1/media/photo-galleries/{id}/image", cts.Token));
    }

    [Fact]
    public async Task AnonymousRequest_IsNotRejected()
    {
        // Deliberately unauthenticated by design (#2060) — an <img src> can't carry an
        // Authorization header. A plain CreateClient() (no fake-auth headers) must not get a 401,
        // unlike every other admin PhotoGallery endpoint.
        var id = await SeedGalleryAsync();
        var handlerMock = MockHandlerReturning(HttpStatusCode.OK, [1, 2, 3], "image/jpeg");
        var client = CreateClientWithUpstreamBackedBy(handlerMock.Object);

        var response = await client.GetAsync($"/api/v1/media/photo-galleries/{id}/image");

        Assert.NotEqual(HttpStatusCode.Unauthorized, response.StatusCode);
    }
}
