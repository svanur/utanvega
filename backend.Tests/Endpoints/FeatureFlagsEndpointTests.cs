using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Tests.WebHost;

namespace Utanvega.Backend.Tests.Endpoints;

/// <summary>
/// Endpoint-level tests for <c>GET /api/v1/features</c> (Program.cs, <c>GetFeatureFlags</c>) — #1945.
/// <c>AdventTestOverride</c>'s own <c>IsProduction()</c> guard is already proven against a mocked
/// <see cref="IWebHostEnvironment"/> in <c>Handlers/AdventHandlerTests.cs</c>; what's new here is the
/// endpoint actually surfacing that singleton's live value in its response, merged in alongside the
/// cached DB-backed flags — not baked into the 5-minute cache entry and never written to the
/// <c>FeatureFlags</c> table.
///
/// <c>AdventTestOverride.FromConfiguration</c> is computed once, eagerly, from
/// <c>builder.Environment</c>/<c>builder.Configuration</c> at <c>WebApplication.CreateBuilder(args)</c>
/// time in <c>Program.cs</c> — before <see cref="TestWebApplicationFactory.ConfigureWebHost"/> gets a
/// chance to intercept anything (same early-binding problem <c>TestWebApplicationFactory</c>'s own doc
/// comment describes for <c>SUPABASE_URL</c> et al.). So reaching it here means setting
/// <c>ASPNETCORE_ENVIRONMENT</c>/<c>ADVENT_UNLOCK_ALL_DOORS</c> as real process environment variables
/// before the factory's lazily-built host comes up, then restoring them in <see cref="Dispose"/> — this
/// is why each test builds its own <see cref="TestWebApplicationFactory"/> rather than sharing one, and
/// why the class is tagged <see cref="TestWebApplicationFactoryCollection"/> to stay off any other such
/// class's lane while it holds process-wide env state. "Staging" (not "Development") stands in for
/// "non-Production" throughout, so as not to also flip Program.cs's <c>IsDevelopment()</c>-gated
/// auto-migrate-on-startup block, exactly as that class's constructor comment warns against.
/// </summary>
[Collection(TestWebApplicationFactoryCollection.Name)]
public class FeatureFlagsEndpointTests : IDisposable
{
    private readonly List<(string Name, string? OriginalValue)> _envToRestore = [];

    private void SetEnv(string name, string? value)
    {
        _envToRestore.Add((name, Environment.GetEnvironmentVariable(name)));
        Environment.SetEnvironmentVariable(name, value);
    }

    public void Dispose()
    {
        foreach (var (name, original) in _envToRestore)
            Environment.SetEnvironmentVariable(name, original);
    }

    [Fact]
    public async Task UnlockAllDoors_EnvVarUnset_NonProduction_AbsentFromResponse()
    {
        SetEnv("ASPNETCORE_ENVIRONMENT", "Staging");
        SetEnv("ADVENT_UNLOCK_ALL_DOORS", null);
        using var factory = new TestWebApplicationFactory();

        var response = await factory.CreateClient().GetAsync("/api/v1/features");
        response.EnsureSuccessStatusCode();
        var flags = await response.Content.ReadFromJsonAsync<Dictionary<string, bool>>();

        Assert.False(flags!.GetValueOrDefault("advent_unlock_all_doors"));
    }

    [Fact]
    public async Task UnlockAllDoors_EnvVarSet_NonProduction_ReturnsTrue()
    {
        SetEnv("ASPNETCORE_ENVIRONMENT", "Staging");
        SetEnv("ADVENT_UNLOCK_ALL_DOORS", "true");
        using var factory = new TestWebApplicationFactory();

        var response = await factory.CreateClient().GetAsync("/api/v1/features");
        response.EnsureSuccessStatusCode();
        var flags = await response.Content.ReadFromJsonAsync<Dictionary<string, bool>>();

        Assert.True(flags!["advent_unlock_all_doors"]);
    }

    [Fact]
    public async Task UnlockAllDoors_EnvVarSet_Production_StaysFalse()
    {
        // Mirrors AdventTestOverride's own guard: even set by mistake on a Production host, the
        // override must stay inert — the endpoint must not expose a true value here.
        SetEnv("ASPNETCORE_ENVIRONMENT", "Production");
        SetEnv("ADVENT_UNLOCK_ALL_DOORS", "true");
        using var factory = new TestWebApplicationFactory();

        var response = await factory.CreateClient().GetAsync("/api/v1/features");
        response.EnsureSuccessStatusCode();
        var flags = await response.Content.ReadFromJsonAsync<Dictionary<string, bool>>();

        Assert.False(flags!.GetValueOrDefault("advent_unlock_all_doors"));
    }

    [Fact]
    public async Task UnlockAllDoors_DbRowNamedTheSame_Production_DoesNotLeakThroughAsTrue()
    {
        // Tester review round 1: a DB-backed FeatureFlag row literally named "advent_unlock_all_doors"
        // must not bypass AdventTestOverride.IsProduction() — the live singleton always wins over
        // whatever the admin-writable FeatureFlags table says, in both directions.
        SetEnv("ASPNETCORE_ENVIRONMENT", "Production");
        SetEnv("ADVENT_UNLOCK_ALL_DOORS", "true");
        using var factory = new TestWebApplicationFactory();
        using (var db = factory.CreateDbContext())
        {
            db.FeatureFlags.Add(new FeatureFlag { Name = "advent_unlock_all_doors", Enabled = true });
            db.SaveChanges();
        }

        var response = await factory.CreateClient().GetAsync("/api/v1/features");
        response.EnsureSuccessStatusCode();
        var flags = await response.Content.ReadFromJsonAsync<Dictionary<string, bool>>();

        Assert.False(flags!.GetValueOrDefault("advent_unlock_all_doors"));
    }

    [Fact]
    public async Task UnlockAllDoors_True_MergesAlongsideDbBackedFlags_WithoutReplacingThem()
    {
        SetEnv("ASPNETCORE_ENVIRONMENT", "Staging");
        SetEnv("ADVENT_UNLOCK_ALL_DOORS", "true");
        using var factory = new TestWebApplicationFactory();
        using (var db = factory.CreateDbContext())
        {
            db.FeatureFlags.Add(new FeatureFlag { Name = "calendar_integration", Enabled = true });
            db.SaveChanges();
        }

        var response = await factory.CreateClient().GetAsync("/api/v1/features");
        response.EnsureSuccessStatusCode();
        var flags = await response.Content.ReadFromJsonAsync<Dictionary<string, bool>>();

        Assert.True(flags!["calendar_integration"]);
        Assert.True(flags!["advent_unlock_all_doors"]);
    }

    [Fact]
    public async Task UnlockAllDoors_True_NeverPersistedToFeatureFlagsTable()
    {
        // AC: advent_unlock_all_doors must never be writable to / readable from the DB-backed
        // FeatureFlags table — it is merged into the response live, after the cached dictionary is
        // built, never fed back into the cache entry or the table it's sourced from.
        SetEnv("ASPNETCORE_ENVIRONMENT", "Staging");
        SetEnv("ADVENT_UNLOCK_ALL_DOORS", "true");
        using var factory = new TestWebApplicationFactory();

        var response = await factory.CreateClient().GetAsync("/api/v1/features");
        response.EnsureSuccessStatusCode();

        using var db = factory.CreateDbContext();
        Assert.False(db.FeatureFlags.Any(f => f.Name == "advent_unlock_all_doors"));
    }
}
