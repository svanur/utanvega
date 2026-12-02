using Moq;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Npgsql;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Application.Events.Commands.CreateEvent;
using Utanvega.Backend.Application.Events.Commands.UpdateEvent;
using Utanvega.Backend.Application.Events.Commands.DeleteEvent;
using Utanvega.Backend.Application.Events.Commands.CancelEvent;
using Utanvega.Backend.Application.Events.Commands.PatchEventStatus;
using Utanvega.Backend.Application.Events.Commands.CreateEdition;
using Utanvega.Backend.Application.Events.Commands.UpdateEdition;
using Utanvega.Backend.Application.Events.Commands.DeleteEdition;
using Utanvega.Backend.Application.Events.Commands.CancelEdition;
using Utanvega.Backend.Application.Events.Commands.CompleteEdition;
using Utanvega.Backend.Application.Events.Commands.PatchEditionRegistrationStatus;
using Utanvega.Backend.Application.Events.Commands.PatchEditionResultsUrl;
using Utanvega.Backend.Application.Events.Commands.PatchEditionRegistrationUrl;
using Utanvega.Backend.Application.Events.Commands.CreateRace;
using Utanvega.Backend.Application.Events.Commands.UpdateRace;
using Utanvega.Backend.Application.Events.Commands.DeleteRace;
using Utanvega.Backend.Application.Events.Commands.GenerateEditionsForSeason;
using Utanvega.Backend.Application.Events.Queries.GetEvents;
using Utanvega.Backend.Application.Events.Queries.GetEvent;
using Utanvega.Backend.Application.Events.Queries.GetEventCalendar;
using Utanvega.Backend.Application.Events.Queries.GetAllEventDetails;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Core.Services;

namespace Utanvega.Backend.Tests.Handlers;

public class EventHandlerTests : IDisposable
{
    private readonly TestDbContextFactory _factory;
    private readonly IScheduleRuleEngine _scheduleEngine = new ScheduleRuleEngine();
    private readonly ICacheInvalidator _cacheInvalidator = new Mock<ICacheInvalidator>().Object;
    private readonly IMemoryCache _memoryCache;

    public EventHandlerTests()
    {
        _factory = new TestDbContextFactory();
        _memoryCache = new MemoryCache(new MemoryCacheOptions());
    }

    public void Dispose()
    {
        _factory.Dispose();
        _memoryCache.Dispose();
    }

    private Event CreateTestEvent(string name = "Test Event")
    {
        return new Event
        {
            Id = Guid.NewGuid(),
            Name = name,
            Slug = name.ToLower().Replace(" ", "-"),
            Type = EventType.Race,
            Status = EventStatus.Active,
            OrganizerName = "Test Org",
            ScheduleRule = new ScheduleRule
            {
                Type = ScheduleType.Yearly,
                Month = 7,
                WeekOfMonth = 2,
                DayOfWeek = DayOfWeek.Saturday,
            },
        };
    }

    private EventEdition CreateTestEdition(Guid eventId, int year = 2025)
    {
        return new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = eventId,
            Year = year,
            Date = new DateOnly(year, 7, 12),
            Title = $"{year} Edition",
            RegistrationStatus = RegistrationStatus.Open,
        };
    }

    private Trail CreateTestTrail(string name = "Test Trail", double length = 55000, TerrainType? terrainType = null, double[]? elevationProfile = null)
    {
        return new Trail
        {
            Id = Guid.NewGuid(),
            Name = name,
            Slug = name.ToLower().Replace(" ", "-"),
            Length = length,
            ElevationGain = 2500,
            ElevationLoss = 2300,
            ActivityTypeId = ActivityType.TrailRunning,
            Status = TrailStatus.Published,
            Type = TrailType.PointToPoint,
            Difficulty = Difficulty.Expert,
            Visibility = Visibility.Public,
            TerrainType = terrainType,
            ElevationProfile = elevationProfile,
        };
    }

    // ─── CreateEventCommand ───

    [Fact]
    public async Task Create_Event_Succeeds()
    {
        using var ctx = _factory.CreateContext();
        var handler = new CreateEventCommandHandler(ctx, _cacheInvalidator);

        var (id, slug) = await handler.Handle(new CreateEventCommand(
            Name: "Laugavegur Ultra",
            Slug: "laugavegur-ultra",
            Description: "55K ultra through the highlands",
            Type: "Race",
            ActivityType: "TrailRunning",
            Status: "Active",
            OrganizerName: "ÍSÍ",
            OrganizerWebsite: "https://marathon.is",
            OrganizerId: null,
            AlertMessage: null,
            AlertSeverity: null,
            LocationId: null,
            ScheduleRule: new ScheduleRule { Type = ScheduleType.Yearly, Month = 7, WeekOfMonth = 2, DayOfWeek = DayOfWeek.Saturday },
            SocialLinks: null
        ), CancellationToken.None);

        Assert.NotEqual(Guid.Empty, id);
        Assert.Equal("laugavegur-ultra", slug);

        using var verifyCtx = _factory.CreateContext();
        var ev = verifyCtx.Events.Find(id);
        Assert.NotNull(ev);
        Assert.Equal("Laugavegur Ultra", ev!.Name);
        Assert.Equal("laugavegur-ultra", ev.Slug);
        Assert.Equal(slug, ev.Slug);
        Assert.Equal(EventStatus.Active, ev.Status);
        Assert.Equal(EventType.Race, ev.Type);
    }

    [Fact]
    public async Task Create_Event_GeneratesSlug_WhenNotProvided()
    {
        using var ctx = _factory.CreateContext();
        var handler = new CreateEventCommandHandler(ctx, _cacheInvalidator);

        var (id, slug) = await handler.Handle(new CreateEventCommand(
            Name: "Reykjavík Marathon",
            Slug: null,
            Description: null,
            Type: "Race",
            ActivityType: "Running",
            Status: "Active",
            OrganizerName: null,
            OrganizerWebsite: null,
            OrganizerId: null,
            AlertMessage: null,
            AlertSeverity: null,
            LocationId: null,
            ScheduleRule: null,
            SocialLinks: null
        ), CancellationToken.None);

        Assert.NotEmpty(slug);
        Assert.DoesNotContain(" ", slug);

        using var verifyCtx = _factory.CreateContext();
        var ev = verifyCtx.Events.Find(id);
        Assert.NotNull(ev);
        Assert.NotEmpty(ev!.Slug);
        Assert.DoesNotContain(" ", ev.Slug);
        Assert.Equal(slug, ev.Slug);
    }

    [Fact]
    public async Task Create_ConcurrentDuplicateSlug_ThrowsInvalidOperationException()
    {
        // #880: the proactive AnyAsync check above only catches the common case. Under a genuine
        // race, two requests can both pass that check before either insert commits, and the loser's
        // insert fails at the DB with a Postgres unique-violation (23505) instead. The handler must
        // catch that at SaveChanges time and rethrow as InvalidOperationException so the admin
        // endpoint's existing `catch (InvalidOperationException) -> 409` path handles it, rather
        // than letting a raw DbUpdateException bubble up as an unhandled 500.
        // #885: the fabricated exception's ConstraintName must match the real Slug index name
        // (IX_Events_Slug) — this is what proves the handler is keying off that specific index,
        // not any 23505 on the Events table.
        using var ctx = TestDbContextFactory.CreateThrowingUniqueViolationContext("IX_Events_Slug");
        var handler = new CreateEventCommandHandler(ctx, _cacheInvalidator);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            handler.Handle(new CreateEventCommand(
                Name: "Laugavegur Ultra",
                Slug: "laugavegur-ultra",
                Description: "55K ultra through the highlands",
                Type: "Race",
                ActivityType: "TrailRunning",
                Status: "Active",
                OrganizerName: "ÍSÍ",
                OrganizerWebsite: "https://marathon.is",
                OrganizerId: null,
                AlertMessage: null,
                AlertSeverity: null,
                LocationId: null,
                ScheduleRule: new ScheduleRule { Type = ScheduleType.Yearly, Month = 7, WeekOfMonth = 2, DayOfWeek = DayOfWeek.Saturday },
                SocialLinks: null
            ), CancellationToken.None));

        Assert.Contains("laugavegur-ultra", ex.Message);
    }

    [Fact]
    public async Task Create_UnrelatedUniqueViolation_IsNotReportedAsSlugConflict()
    {
        // #885: a 23505 on the Events table that isn't a Slug-index violation (e.g. a future
        // second unique constraint) must not be mislabeled as "slug already exists" — it should
        // propagate as-is so it surfaces as an unhandled 500 rather than a misleading 409.
        using var ctx = TestDbContextFactory.CreateThrowingUniqueViolationContext("IX_Events_SomeOtherColumn");
        var handler = new CreateEventCommandHandler(ctx, _cacheInvalidator);

        var ex = await Assert.ThrowsAsync<DbUpdateException>(() =>
            handler.Handle(new CreateEventCommand(
                Name: "Laugavegur Ultra",
                Slug: "laugavegur-ultra",
                Description: "55K ultra through the highlands",
                Type: "Race",
                ActivityType: "TrailRunning",
                Status: "Active",
                OrganizerName: "ÍSÍ",
                OrganizerWebsite: "https://marathon.is",
                OrganizerId: null,
                AlertMessage: null,
                AlertSeverity: null,
                LocationId: null,
                ScheduleRule: new ScheduleRule { Type = ScheduleType.Yearly, Month = 7, WeekOfMonth = 2, DayOfWeek = DayOfWeek.Saturday },
                SocialLinks: null
            ), CancellationToken.None));

        Assert.IsType<PostgresException>(ex.InnerException);
    }

    [Fact]
    public async Task Create_Event_WithUnknownTagId_ThrowsValidationException()
    {
        // #2003: TagIds previously went straight into EventTags with no existence check, so a
        // bad Guid reached SaveChangesAsync as an FK violation and surfaced as an unhandled 500
        // instead of a structured 400 — the same ValidationException convention UpdateTrailCommand
        // already uses for a bad TerrainType.
        using var ctx = _factory.CreateContext();
        var handler = new CreateEventCommandHandler(ctx, _cacheInvalidator);

        var unknownTagId = Guid.NewGuid();
        await Assert.ThrowsAsync<FluentValidation.ValidationException>(() =>
            handler.Handle(new CreateEventCommand(
                Name: "Laugavegur Ultra",
                Slug: "laugavegur-ultra",
                Description: null,
                Type: "Race",
                ActivityType: "TrailRunning",
                Status: "Active",
                OrganizerName: null,
                OrganizerWebsite: null,
                OrganizerId: null,
                AlertMessage: null,
                AlertSeverity: null,
                LocationId: null,
                ScheduleRule: null,
                SocialLinks: null,
                TagIds: [unknownTagId]
            ), CancellationToken.None));

        using var verifyCtx = _factory.CreateContext();
        Assert.False(await verifyCtx.Events.AnyAsync(e => e.Slug == "laugavegur-ultra"));
    }

    // ─── UpdateEventCommand ───

    [Fact]
    public async Task Update_ExistingEvent_Succeeds()
    {
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateEventCommand(
                Id: ev.Id,
                Name: "Updated Name",
                Slug: null, // null leaves the existing slug untouched
                Description: "Updated desc",
                Type: "Festival",
                ActivityType: "Canicross",
                Status: "Cancelled",
                OrganizerName: "New Org",
                OrganizerWebsite: "https://new.is",
                OrganizerId: null,
                AlertMessage: null,
                AlertSeverity: null,
                LocationId: null,
                ScheduleRule: null,
                SocialLinks: null,
                GpxPointLat: null,
                GpxPointLng: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.Events.Find(ev.Id);
            Assert.Equal("Updated Name", updated!.Name);
            Assert.Equal(EventStatus.Cancelled, updated.Status);
            Assert.Equal(EventType.Festival, updated.Type);
            Assert.NotNull(updated.UpdatedAt);
        }
    }

    [Fact]
    public async Task Update_NonExistentEvent_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new UpdateEventCommand(
            Id: Guid.NewGuid(),
            Name: "Nothing",
            Slug: null,
            Description: null,
            Type: "Race",
            ActivityType: "TrailRunning",
            Status: "Active",
            OrganizerName: null,
            OrganizerWebsite: null,
            OrganizerId: null,
            AlertMessage: null,
            AlertSeverity: null,
            LocationId: null,
            ScheduleRule: null,
            SocialLinks: null,
            GpxPointLat: null,
            GpxPointLng: null
        ), CancellationToken.None);

        Assert.False(result);
    }

    [Fact]
    public async Task Update_Event_WithUnknownTagId_ThrowsValidationException()
    {
        // #2003: the tag-sync loop's "Add new tags" step had the same gap as CreateEvent — an
        // unknown Guid in TagIds must be rejected before it reaches SaveChangesAsync as an FK
        // violation.
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var updateCtx = _factory.CreateContext();
        var handler = new UpdateEventCommandHandler(updateCtx, _cacheInvalidator);
        var unknownTagId = Guid.NewGuid();

        await Assert.ThrowsAsync<FluentValidation.ValidationException>(() =>
            handler.Handle(new UpdateEventCommand(
                Id: ev.Id,
                Name: ev.Name,
                Slug: null,
                Description: null,
                Type: "Race",
                ActivityType: "TrailRunning",
                Status: "Active",
                OrganizerName: null,
                OrganizerWebsite: null,
                OrganizerId: null,
                AlertMessage: null,
                AlertSeverity: null,
                LocationId: null,
                ScheduleRule: null,
                SocialLinks: null,
                GpxPointLat: null,
                GpxPointLng: null,
                TagIds: [unknownTagId]
            ), CancellationToken.None));

        using var verifyCtx = _factory.CreateContext();
        Assert.Empty(verifyCtx.EventTags.Where(t => t.EventId == ev.Id));
    }

    // ─── DeleteEventCommand ───

    [Fact]
    public async Task Delete_ExistingEvent_Succeeds()
    {
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new DeleteEventCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(
                new DeleteEventCommand(ev.Id), CancellationToken.None);
            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Null(ctx.Events.Find(ev.Id));
        }
    }

    [Fact]
    public async Task Delete_NonExistentEvent_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new DeleteEventCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(
            new DeleteEventCommand(Guid.NewGuid()), CancellationToken.None);
        Assert.False(result);
    }

    [Fact]
    public async Task Delete_Event_CascadesDeleteToEditionsAndRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "55K Ultra",
            DistanceLabel = "55 km",
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new DeleteEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new DeleteEventCommand(ev.Id), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Null(ctx.EventEditions.Find(edition.Id));
            Assert.Null(ctx.Races.Find(race.Id));
        }
    }

    // ─── CreateEditionCommand ───

    [Fact]
    public async Task Create_Edition_Succeeds()
    {
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        // A future date, not a fixed literal — otherwise this test silently starts exercising
        // #656's past-date-defaults-to-Completed path once the calendar catches up with it.
        var futureDate = DateOnly.FromDateTime(DateTime.UtcNow.AddYears(1));

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: futureDate.Year,
            Date: futureDate,
            EndDate: null,
            Title: "Edition",
            RegistrationUrl: "https://register.is",
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "Open",
            TrailId: null
        ), CancellationToken.None);

        Assert.NotEqual(Guid.Empty, id);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.NotNull(edition);
        Assert.Equal(futureDate.Year, edition!.Year);
        Assert.Equal(futureDate, edition.Date);
        Assert.Equal(RegistrationStatus.Open, edition.RegistrationStatus);
    }

    [Fact]
    public async Task Create_Edition_DefaultsToUnconfirmed_WhenStatusNotProvided()
    {
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        // Future date: a past one would now (correctly, per #656) default to Completed instead.
        var futureDate = DateOnly.FromDateTime(DateTime.UtcNow.AddYears(1));

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: futureDate.Year,
            Date: futureDate,
            EndDate: null,
            Title: "Edition",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "NotStarted",
            TrailId: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Unconfirmed, edition!.Status);
    }

    [Fact]
    public async Task Create_Edition_DefaultsToCompleted_WhenDateInPast()
    {
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        var pastDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-30));

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: pastDate.Year,
            Date: pastDate,
            EndDate: null,
            Title: "Past Edition",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "Open",
            TrailId: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Completed, edition!.Status);
        Assert.Equal(RegistrationStatus.Closed, edition.RegistrationStatus);
    }

    [Fact]
    public async Task Create_Edition_DefaultsToCompleted_WhenMultiDayEventEndedYesterday()
    {
        // Multi-day event: both Date and EndDate are in the past (the event ran and ended
        // yesterday), so the effective date used for the past-check — EndDate ?? Date — is
        // in the past either way and the edition should auto-complete.
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        var today = DateOnly.FromDateTime(DateTime.UtcNow);

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: today.Year,
            Date: today.AddDays(-1),
            EndDate: today.AddDays(-1),
            Title: "Multi-day, just ended",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "NotStarted",
            TrailId: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Completed, edition!.Status);
    }

    [Fact]
    public async Task Create_Edition_StaysUnconfirmed_WhenMultiDayEventIsOngoing()
    {
        // Multi-day event still in progress: Date is in the past but EndDate is in the future,
        // so the effective date (EndDate ?? Date) has NOT yet elapsed. This is the case that
        // actually discriminates EndDate ?? Date from a naive Date-only past check — if the
        // handler wrongly used Date alone, this edition would be incorrectly auto-completed.
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        var today = DateOnly.FromDateTime(DateTime.UtcNow);

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: today.Year,
            Date: today.AddDays(-1),
            EndDate: today.AddDays(1),
            Title: "Multi-day, still ongoing",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "Open",
            TrailId: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Unconfirmed, edition!.Status);
    }

    [Fact]
    public async Task Create_Edition_RegistrationNotRequired_StaysNotRequired_WhenDateInPast()
    {
        // CompleteWithRaces() closes registration unless it's explicitly NotRequired — that
        // exception must survive the creation-time completion path too.
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        var pastDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-30));

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: pastDate.Year,
            Date: pastDate,
            EndDate: null,
            Title: "Past, no registration",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "NotRequired",
            TrailId: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Completed, edition!.Status);
        Assert.Equal(RegistrationStatus.NotRequired, edition.RegistrationStatus);
    }

    [Fact]
    public async Task Create_Edition_UsesExplicitStatus_WhenProvided()
    {
        // Regression test: CreateEditionCommand previously had no Status property at all, so the
        // admin form's status field was silently dropped — every new edition landed on the entity's
        // hardcoded default no matter what was selected (or auto-selected for a past-dated edition).
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: 2020,
            Date: new DateOnly(2020, 7, 12),
            EndDate: null,
            Title: "2020 Edition",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "NotStarted",
            TrailId: null,
            Status: "Completed"
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Completed, edition!.Status);
    }

    [Fact]
    public async Task Create_Edition_DefaultsToCompleted_WhenHiddenAndDateInPast()
    {
        // #760: Hidden is now the admin form's own default Status for a brand-new edition (see
        // emptyEditionForm/the Year-field nudge in EventDetailPage), so a past-dated draft edition
        // created that way must auto-complete exactly like the plain Unconfirmed default did before
        // it — otherwise every past-dated edition created through the normal "Add edition" flow
        // would sit as a hidden draft forever instead of reading as Completed from the start.
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        var pastDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-30));

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: pastDate.Year,
            Date: pastDate,
            EndDate: null,
            Title: "Past, admin-default hidden",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "NotStarted",
            TrailId: null,
            Status: "Hidden"
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Completed, edition!.Status);
        Assert.Equal(RegistrationStatus.Closed, edition.RegistrationStatus);
    }

    [Fact]
    public async Task Create_Edition_PreservesExplicitCancelled_WhenDateInPast()
    {
        // Unlike Hidden (see Create_Edition_DefaultsToCompleted_WhenHiddenAndDateInPast above),
        // Cancelled is never an admin-form default — it's only reachable via the dedicated
        // row-level Cancel action on an existing edition, so a past date alongside an explicit
        // Cancelled status must still be respected rather than silently promoted to Completed.
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        var pastDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-30));

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: pastDate.Year,
            Date: pastDate,
            EndDate: null,
            Title: "Past, deliberately cancelled",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "NotStarted",
            TrailId: null,
            Status: "Cancelled"
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.Equal(EditionStatus.Cancelled, edition!.Status);
    }

    // ─── UpdateEditionCommand ───

    [Fact]
    public async Task Update_ExistingEdition_Succeeds()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2026,
                Date: new DateOnly(2026, 7, 11),
                EndDate: null,
                Title: "2026 Edition",
                RegistrationUrl: "https://new-register.is",
                ResultsUrl: "https://results.is",
                Notes: "Updated notes",
                RegistrationStatus: "Closed",
                TrailId: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.EventEditions.Find(edition.Id);
            Assert.Equal(2026, updated!.Year);
            Assert.Equal("2026 Edition", updated.Title);
            Assert.Equal(RegistrationStatus.Closed, updated.RegistrationStatus);
        }
    }

    // #1070 round 1 review: a Series edition with at least one dated race has Date/EndDate derived
    // live at read time (EditionStatusHelpers.ComputeEffectiveEditionDates), so every DTO it's ever
    // read through — including the one the admin "Edit edition" dialog pre-seeds its own disabled
    // Start/End date fields from — already reflects that derived value, not the raw stored one.
    // Without a write-side guard, saving any other field on that same dialog re-submits the form's
    // date/endDate (still carrying the derived snapshot) through this same PUT, silently persisting
    // it back into the stored columns and destroying the "fall back to stored values" ground truth
    // the whole feature's chicken-and-egg fallback relies on the next time the race set changes.
    // This proves the guard (UpdateEditionCommandHandler's IsEditionDateDerivedFromRaces check)
    // actually stops that write, rather than relying on manual reasoning alone.
    [Fact]
    public async Task Update_SeriesEditionWithDatedRaces_IgnoresSubmittedDateEndDate()
    {
        var ev = CreateTestEvent();
        ev.Type = EventType.Series;
        var edition = CreateTestEdition(ev.Id);
        edition.Date = new DateOnly(2026, 1, 1);
        edition.EndDate = new DateOnly(2026, 1, 2);
        var raceA = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Leg 1", SortOrder = 0, DateOfRace = new DateOnly(2026, 4, 1) };
        var raceB = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Leg 2", SortOrder = 1, DateOfRace = new DateOnly(2026, 8, 20) };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(raceA, raceB);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            // Simulates the admin dialog resaving some unrelated field (Notes) while Start/End date
            // sit disabled — the submitted Date/EndDate below are the already-derived min/max the
            // dialog received on read (2026-04-01/2026-08-20), deliberately not the stale stored
            // values seeded above (2026-01-01/2026-01-02), the same shape a real client payload
            // would take.
            var result = await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2026,
                Date: new DateOnly(2026, 4, 1),
                EndDate: new DateOnly(2026, 8, 20),
                Title: edition.Title,
                RegistrationUrl: null,
                ResultsUrl: null,
                Notes: "Updated notes",
                RegistrationStatus: "Open",
                TrailId: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.EventEditions.Find(edition.Id);
            // The stored columns must stay exactly as originally seeded — untouched by the
            // already-derived values the client submitted.
            Assert.Equal(new DateOnly(2026, 1, 1), updated!.Date);
            Assert.Equal(new DateOnly(2026, 1, 2), updated.EndDate);
            // Confirms the rest of the payload still saved normally — this is a targeted guard on
            // Date/EndDate only, not a wholesale "ignore this request" bug.
            Assert.Equal("Updated notes", updated.Notes);
        }
    }

    // Regression guard for the fix above: a non-Series edition (even with dated races) must keep
    // writing Date/EndDate through unconditionally, exactly as Update_ExistingEdition_Succeeds
    // already covers for a raceless edition — IsEditionDateDerivedFromRaces must gate on EventType
    // too, not just "has dated races".
    [Fact]
    public async Task Update_NonSeriesEditionWithDatedRaces_StillWritesSubmittedDateEndDate()
    {
        var ev = CreateTestEvent(); // EventType.Race by default
        var edition = CreateTestEdition(ev.Id);
        edition.Date = new DateOnly(2026, 1, 1);
        edition.EndDate = null;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, DateOfRace = new DateOnly(2026, 4, 1) };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2026,
                Date: new DateOnly(2026, 7, 11),
                EndDate: new DateOnly(2026, 7, 12),
                Title: edition.Title,
                RegistrationUrl: null,
                ResultsUrl: null,
                Notes: null,
                RegistrationStatus: "Open",
                TrailId: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.EventEditions.Find(edition.Id);
            Assert.Equal(new DateOnly(2026, 7, 11), updated!.Date);
            Assert.Equal(new DateOnly(2026, 7, 12), updated.EndDate);
        }
    }

    // #1261: the write-side guard above must agree with the read-side derivation
    // (GetEventsQuery/GetAllEventDetailsQuery) on which races count — both now exclude Cancelled
    // races from the gate's raceDates input, so a Cancelled race's date never keeps this guard
    // active (or inactive) when the read side would disagree.
    [Fact]
    public async Task Update_SeriesEditionWithCancelledAndActiveDatedRaces_StillIgnoresSubmittedDateEndDate()
    {
        var ev = CreateTestEvent();
        ev.Type = EventType.Series;
        var edition = CreateTestEdition(ev.Id);
        edition.Date = new DateOnly(2026, 1, 1);
        edition.EndDate = new DateOnly(2026, 1, 2);
        // Cancelled, dated earlier than the only real race — must not count toward "has dated
        // races" on its own, but there is still a non-cancelled dated race here too, so the gate
        // stays active either way. (The actually discriminating case — every dated race Cancelled
        // — is covered separately below.)
        var cancelledRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Cancelled Heat", SortOrder = 0, DateOfRace = new DateOnly(2025, 12, 1), Status = RaceStatus.Cancelled };
        var activeRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Leg 1", SortOrder = 1, DateOfRace = new DateOnly(2026, 4, 1), Status = RaceStatus.Active };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(cancelledRace, activeRace);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            // Submitted Date/EndDate mirror the derived single-race value the admin dialog would
            // have shown (2026-04-01) — must still be rejected in favour of the stored columns.
            var result = await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2026,
                Date: new DateOnly(2026, 4, 1),
                EndDate: new DateOnly(2026, 4, 1),
                Title: edition.Title,
                RegistrationUrl: null,
                ResultsUrl: null,
                Notes: "Updated notes",
                RegistrationStatus: "Open",
                TrailId: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.EventEditions.Find(edition.Id);
            Assert.Equal(new DateOnly(2026, 1, 1), updated!.Date);
            Assert.Equal(new DateOnly(2026, 1, 2), updated.EndDate);
        }
    }

    // #1261 edge case: this is the case that actually discriminates the fix — before excluding
    // Cancelled races from this gate's input, a Series edition whose only dated race was Cancelled
    // still read as "derived" (raceDates.Count > 0 counted the cancelled race), silently dropping
    // whatever Date/EndDate the admin dialog submitted even though the dialog itself now shows
    // those fields as editable (its own isDateDerivedFromRaces excludes Cancelled races too, see
    // EventDetailPage.tsx's seriesDatedRaceDates). Excluding Cancelled here makes the gate agree:
    // the filtered list is empty, so the guard steps aside and the submitted values are written.
    [Fact]
    public async Task Update_SeriesEditionWithOnlyCancelledDatedRaces_WritesSubmittedDateEndDate()
    {
        var ev = CreateTestEvent();
        ev.Type = EventType.Series;
        var edition = CreateTestEdition(ev.Id);
        edition.Date = new DateOnly(2025, 1, 1);
        edition.EndDate = new DateOnly(2025, 1, 2);
        var cancelledRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Cancelled Heat", SortOrder = 0, DateOfRace = new DateOnly(2026, 4, 1), Status = RaceStatus.Cancelled };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(cancelledRace);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2027,
                Date: new DateOnly(2027, 5, 5),
                EndDate: new DateOnly(2027, 5, 6),
                Title: edition.Title,
                RegistrationUrl: null,
                ResultsUrl: null,
                Notes: null,
                RegistrationStatus: "Open",
                TrailId: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.EventEditions.Find(edition.Id);
            Assert.Equal(new DateOnly(2027, 5, 5), updated!.Date);
            Assert.Equal(new DateOnly(2027, 5, 6), updated.EndDate);
        }
    }

    // ─── DeleteEditionCommand ───

    [Fact]
    public async Task Delete_ExistingEdition_Succeeds()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new DeleteEditionCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(
                new DeleteEditionCommand(edition.Id), CancellationToken.None);
            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Null(ctx.EventEditions.Find(edition.Id));
        }
    }

    // ─── CreateRaceCommand ───

    [Fact]
    public async Task Create_Race_Succeeds()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "55K Ultra",
            DistanceLabel: "55 km",
            CutoffMinutes: 720,
            Description: "The main event",
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: 200,
            ItraPoints: 4,
            CertifiedBy: "ITRA",
            PrizeMoney: 1000m,
            ChampionshipCategory: null,
            DateOfRace: new DateOnly(2025, 7, 12),
            StartTime: new TimeOnly(8, 0)
        ), CancellationToken.None);

        Assert.NotEqual(Guid.Empty, id);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal("55K Ultra", race!.Name);
        Assert.Equal(720, race.CutoffMinutes);
        Assert.Equal(4, race.ItraPoints);
        Assert.Equal(200, race.MaxParticipants);
    }

    [Fact]
    public async Task Create_Race_WithRegistrationOpensMinutesBeforeRace_PersistsIt()
    {
        // #1553: the per-race registration-opens window threads through CreateRaceCommand into
        // the entity, same as every other race field.
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "Leg 1",
            DistanceLabel: "10 km",
            CutoffMinutes: null,
            Description: null,
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: null,
            ItraPoints: null,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: new DateOnly(2026, 6, 10),
            StartTime: new TimeOnly(19, 30),
            RegistrationOpensMinutesBeforeRace: 2880
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal(2880, race!.RegistrationOpensMinutesBeforeRace);
    }

    [Fact]
    public async Task Create_Race_UnderCompletedEdition_ForcesCompletedAndClosed()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Completed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        // Client sends Active/Available anyway — the server must override it, the same way a
        // direct API POST bypassing the admin form's own lock would.
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "10K Fun Run",
            DistanceLabel: "10 km",
            CutoffMinutes: null,
            Description: null,
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: null,
            ItraPoints: null,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: null,
            StartTime: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal(RaceStatus.Completed, race!.Status);
        Assert.Equal(TicketStatus.Closed, race.TicketStatus);
    }

    [Fact]
    public async Task Create_Race_UnderCompletedEdition_KeepsExplicitNonActiveStatus()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Completed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        // Client explicitly sends Cancelled — this must NOT be overridden to Completed, mirroring
        // CompleteWithRaces()'s own Where(r => r.Status == RaceStatus.Active) rule.
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "10K Fun Run",
            DistanceLabel: "10 km",
            CutoffMinutes: null,
            Description: null,
            Status: "Cancelled",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: null,
            ItraPoints: null,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: null,
            StartTime: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal(RaceStatus.Cancelled, race!.Status);
    }

    [Fact]
    public async Task Create_Race_UnderActiveEdition_KeepsSubmittedStatus()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Confirmed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "10K Fun Run",
            DistanceLabel: "10 km",
            CutoffMinutes: null,
            Description: null,
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: null,
            ItraPoints: null,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: null,
            StartTime: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal(RaceStatus.Active, race!.Status);
        Assert.Equal(TicketStatus.Available, race.TicketStatus);
    }

    // ─── UpdateRaceCommand ───

    [Fact]
    public async Task Update_ExistingRace_Succeeds()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "10K Fun Run",
            SortOrder = 1,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateRaceCommand(
                Id: race.Id,
                TrailId: null,
                Name: "10K Competitive",
                DistanceLabel: "10 km",
                CutoffMinutes: 120,
                Description: "Fast and fun",
                Status: "Active",
                SortOrder: 2,
                TicketStatus: "SoldOut",
                ResultType: "Time",
                MaxParticipants: 100,
                ItraPoints: 1,
                CertifiedBy: null,
                PrizeMoney: 0,
                ChampionshipCategory: null,
                DateOfRace: null,
                StartTime: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.Races.Find(race.Id);
            Assert.Equal("10K Competitive", updated!.Name);
            Assert.Equal(120, updated.CutoffMinutes);
            Assert.Equal(TicketStatus.SoldOut, updated.TicketStatus);
        }
    }

    [Fact]
    public async Task Update_Race_RegistrationOpensMinutesBeforeRace_RoundTripsSetAndCleared()
    {
        // #1553: set-then-clear round trip — UpdateRaceCommand always writes whatever the client
        // sent (unlike CutoffMinutes, which has no "patch-if-provided" special case either), so a
        // null in the request must clear a previously-set value, not leave it untouched.
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Leg 2",
            SortOrder = 1,
            DateOfRace = new DateOnly(2026, 7, 10),
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateRaceCommand(
                Id: race.Id,
                TrailId: null,
                Name: race.Name,
                DistanceLabel: null,
                CutoffMinutes: null,
                Description: null,
                Status: "Active",
                SortOrder: race.SortOrder,
                TicketStatus: "Available",
                ResultType: "Time",
                MaxParticipants: null,
                ItraPoints: null,
                CertifiedBy: null,
                PrizeMoney: 0,
                ChampionshipCategory: null,
                DateOfRace: race.DateOfRace,
                StartTime: null,
                RegistrationOpensMinutesBeforeRace: 1440
            ), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Equal(1440, ctx.Races.Find(race.Id)!.RegistrationOpensMinutesBeforeRace);
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateRaceCommand(
                Id: race.Id,
                TrailId: null,
                Name: race.Name,
                DistanceLabel: null,
                CutoffMinutes: null,
                Description: null,
                Status: "Active",
                SortOrder: race.SortOrder,
                TicketStatus: "Available",
                ResultType: "Time",
                MaxParticipants: null,
                ItraPoints: null,
                CertifiedBy: null,
                PrizeMoney: 0,
                ChampionshipCategory: null,
                DateOfRace: race.DateOfRace,
                StartTime: null,
                RegistrationOpensMinutesBeforeRace: null
            ), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Null(ctx.Races.Find(race.Id)!.RegistrationOpensMinutesBeforeRace);
        }
    }

    [Fact]
    public async Task Update_NonExistentRace_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new UpdateRaceCommand(
            Id: Guid.NewGuid(),
            TrailId: null,
            Name: "Nothing",
            DistanceLabel: null,
            CutoffMinutes: null,
            Description: null,
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: null,
            ItraPoints: 0,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: null,
            StartTime: null
        ), CancellationToken.None);

        Assert.False(result);
    }

    [Fact]
    public async Task Create_Race_WithActivityType_SavesCorrectly()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "1km Swim",
            DistanceLabel: "1 km",
            CutoffMinutes: null,
            Description: null,
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Time",
            MaxParticipants: null,
            ItraPoints: null,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: null,
            StartTime: null,
            ActivityType: "Swim"
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal(ActivityType.Swim, race!.ActivityType);
    }

    [Fact]
    public async Task Update_Race_ActivityType_SavesCorrectly()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "1km Swim",
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateRaceCommand(
                Id: race.Id,
                TrailId: null,
                Name: "1km Swim",
                DistanceLabel: "1 km",
                CutoffMinutes: null,
                Description: null,
                Status: "Active",
                SortOrder: 0,
                TicketStatus: "Available",
                ResultType: "Time",
                MaxParticipants: null,
                ItraPoints: null,
                CertifiedBy: null,
                PrizeMoney: 0,
                ChampionshipCategory: null,
                DateOfRace: null,
                StartTime: null,
                ActivityType: "Swim"
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.Races.Find(race.Id);
            Assert.Equal(ActivityType.Swim, updated!.ActivityType);
        }
    }

    [Fact]
    public async Task Create_Race_WithResultType_SavesCorrectly()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var raceCtx = _factory.CreateContext();
        var handler = new CreateRaceCommandHandler(raceCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateRaceCommand(
            EventEditionId: edition.Id,
            TrailId: null,
            Name: "24 Hour Run",
            DistanceLabel: "How far can you go",
            CutoffMinutes: 1440,
            Description: null,
            Status: "Active",
            SortOrder: 0,
            TicketStatus: "Available",
            ResultType: "Distance",
            MaxParticipants: null,
            ItraPoints: null,
            CertifiedBy: null,
            PrizeMoney: 0,
            ChampionshipCategory: null,
            DateOfRace: null,
            StartTime: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var race = verifyCtx.Races.Find(id);
        Assert.NotNull(race);
        Assert.Equal(ResultType.Distance, race!.ResultType);
    }

    [Fact]
    public async Task Update_Race_ResultType_SavesCorrectly()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Backyard Ultra",
            SortOrder = 0,
            ResultType = ResultType.Time,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new UpdateRaceCommand(
                Id: race.Id,
                TrailId: null,
                Name: "Backyard Ultra",
                DistanceLabel: "Last man standing",
                CutoffMinutes: null,
                Description: null,
                Status: "Active",
                SortOrder: 0,
                TicketStatus: "Available",
                ResultType: "Laps",
                MaxParticipants: null,
                ItraPoints: null,
                CertifiedBy: null,
                PrizeMoney: 0,
                ChampionshipCategory: null,
                DateOfRace: null,
                StartTime: null
            ), CancellationToken.None);

            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.Races.Find(race.Id);
            Assert.Equal(ResultType.Laps, updated!.ResultType);
        }
    }

    [Fact]
    public async Task Update_Race_ActivityType_ClearsWhenNull()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Swim Leg",
            SortOrder = 0,
            ActivityType = ActivityType.Swim,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateRaceCommand(
                Id: race.Id,
                TrailId: null,
                Name: "Swim Leg",
                DistanceLabel: null,
                CutoffMinutes: null,
                Description: null,
                Status: "Active",
                SortOrder: 0,
                TicketStatus: "Available",
                ResultType: "Time",
                MaxParticipants: null,
                ItraPoints: null,
                CertifiedBy: null,
                PrizeMoney: 0,
                ChampionshipCategory: null,
                DateOfRace: null,
                StartTime: null,
                ActivityType: null   // explicitly cleared
            ), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updated = ctx.Races.Find(race.Id);
            Assert.Null(updated!.ActivityType);
        }
    }

    // ─── DeleteRaceCommand ───

    [Fact]
    public async Task Delete_ExistingRace_Succeeds()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Half Marathon",
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new DeleteRaceCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(
                new DeleteRaceCommand(race.Id), CancellationToken.None);
            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Null(ctx.Races.Find(race.Id));
        }
    }

    // ─── GenerateEditionsForSeasonCommand ───

    [Fact]
    public async Task GenerateEditions_CreatesEditionsFromScheduleRule()
    {
        var ev = CreateTestEvent();
        ev.ScheduleRule = new ScheduleRule
        {
            Type = ScheduleType.Seasonal,
            DayOfWeek = DayOfWeek.Thursday,
            MonthStart = 10,
            MonthEnd = 12,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        // A future range, not a fixed literal — otherwise this test silently starts exercising
        // #656's past-date-defaults-to-Completed path once the calendar catches up with it.
        var futureYear = DateOnly.FromDateTime(DateTime.UtcNow).AddYears(2).Year;

        using var genCtx = _factory.CreateContext();
        var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
        var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
            EventId: ev.Id,
            From: new DateOnly(futureYear, 10, 1),
            To: new DateOnly(futureYear, 12, 31)
        ), CancellationToken.None);

        Assert.NotEmpty(result.EditionIds);

        using var verifyCtx = _factory.CreateContext();
        var editions = verifyCtx.EventEditions.Where(e => e.EventId == ev.Id).ToList();
        Assert.Equal(result.EditionIds.Count, editions.Count);
        Assert.All(editions, e => Assert.NotNull(e.Date));
        // Auto-generated editions haven't been individually confirmed by an admin, even though the
        // recurring schedule that produced them was — same as a manually added edition.
        Assert.All(editions, e => Assert.Equal(EditionStatus.Unconfirmed, e.Status));
    }

    [Fact]
    public async Task GenerateEditions_Standard_DefaultsToCompleted_WhenDateInPast()
    {
        var ev = CreateTestEvent();
        ev.ScheduleRule = new ScheduleRule
        {
            Type = ScheduleType.Seasonal,
            DayOfWeek = DayOfWeek.Thursday,
            MonthStart = 10,
            MonthEnd = 12,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var genCtx = _factory.CreateContext();
        var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
        var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
            EventId: ev.Id,
            From: new DateOnly(2020, 10, 1),
            To: new DateOnly(2020, 12, 31)
        ), CancellationToken.None);

        Assert.NotEmpty(result.EditionIds);

        using var verifyCtx = _factory.CreateContext();
        var editions = verifyCtx.EventEditions.Where(e => e.EventId == ev.Id).ToList();
        // Every one of these editions is dated well in the past — consistent with a manually
        // created past-dated edition (#656), it should read as Completed from creation, not
        // Unconfirmed.
        Assert.All(editions, e => Assert.Equal(EditionStatus.Completed, e.Status));
        Assert.All(editions, e => Assert.Equal(RegistrationStatus.Closed, e.RegistrationStatus));
    }

    [Fact]
    public async Task GenerateEditions_ReturnsEmpty_WhenNoScheduleRule()
    {
        var ev = CreateTestEvent();
        ev.ScheduleRule = null;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var genCtx = _factory.CreateContext();
        var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
        var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
            EventId: ev.Id,
            From: new DateOnly(2025, 1, 1),
            To: new DateOnly(2025, 12, 31)
        ), CancellationToken.None);

        Assert.Empty(result.EditionIds);
        Assert.Equal(0, result.RacesCreated);
    }

    [Fact]
    public async Task GenerateEditions_Series_GroupsBySeasonAndCreatesRaces()
    {
        var ev = CreateTestEvent("Powerade vetrarhlaup");
        ev.Type = EventType.Series;
        ev.ScheduleRule = new ScheduleRule
        {
            Type = ScheduleType.Seasonal,
            DayOfWeek = DayOfWeek.Thursday,
            WeekOfMonth = 2,
            MonthStart = 10,
            MonthEnd = 3,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        // A future season, not fixed literals — otherwise this test silently starts exercising
        // #656's past-date-defaults-to-Completed path once the calendar catches up with it.
        var seasonYear = DateOnly.FromDateTime(DateTime.UtcNow).AddYears(2).Year;

        using var genCtx = _factory.CreateContext();
        var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
        var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
            EventId: ev.Id,
            From: new DateOnly(seasonYear, 10, 1),
            To: new DateOnly(seasonYear + 1, 3, 31),
            SeasonStartMonth: 10
        ), CancellationToken.None);

        // Should create 1 edition (season) with 6 races (Oct–Mar)
        Assert.Single(result.EditionIds);
        Assert.Equal(6, result.RacesCreated);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions
            .Where(e => e.EventId == ev.Id)
            .Single();
        Assert.Equal(seasonYear, edition.Year);
        Assert.Contains(seasonYear.ToString(), edition.Title!);
        Assert.Equal(EditionStatus.Unconfirmed, edition.Status);

        var races = verifyCtx.Races.Where(r => r.EventEditionId == edition.Id).OrderBy(r => r.SortOrder).ToList();
        Assert.Equal(6, races.Count);
        Assert.All(races, r => Assert.NotNull(r.DateOfRace));
        // First race should be in October, last in March
        Assert.Equal(10, races[0].DateOfRace!.Value.Month);
        Assert.Equal(3, races[^1].DateOfRace!.Value.Month);
    }

    [Fact]
    public async Task GenerateEditions_Series_DefaultsToCompleted_WhenSeasonEndsInPast()
    {
        var ev = CreateTestEvent("Powerade vetrarhlaup - past");
        ev.Type = EventType.Series;
        ev.ScheduleRule = new ScheduleRule
        {
            Type = ScheduleType.Seasonal,
            DayOfWeek = DayOfWeek.Thursday,
            WeekOfMonth = 2,
            MonthStart = 10,
            MonthEnd = 3,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var genCtx = _factory.CreateContext();
        var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
        var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
            EventId: ev.Id,
            From: new DateOnly(2019, 10, 1),
            To: new DateOnly(2020, 3, 31),
            SeasonStartMonth: 10
        ), CancellationToken.None);

        Assert.Single(result.EditionIds);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions
            .Where(e => e.EventId == ev.Id)
            .Single();
        // The whole season (its last race date) is long over, consistent with every one of its
        // races already being Completed — the edition itself should read as Completed too, not
        // Unconfirmed.
        Assert.Equal(EditionStatus.Completed, edition.Status);

        var races = verifyCtx.Races.Where(r => r.EventEditionId == edition.Id).ToList();
        Assert.NotEmpty(races);
        Assert.All(races, r => Assert.Equal(RaceStatus.Completed, r.Status));
    }

    [Fact]
    public async Task GenerateEditions_Series_IsIdempotent()
    {
        var ev = CreateTestEvent("Winter Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = new ScheduleRule
        {
            Type = ScheduleType.Seasonal,
            DayOfWeek = DayOfWeek.Thursday,
            WeekOfMonth = 2,
            MonthStart = 10,
            MonthEnd = 12,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        // First run
        using (var genCtx = _factory.CreateContext())
        {
            var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
            var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
                EventId: ev.Id,
                From: new DateOnly(2025, 10, 1),
                To: new DateOnly(2025, 12, 31),
                SeasonStartMonth: 10
            ), CancellationToken.None);
            Assert.Single(result.EditionIds);
            Assert.True(result.RacesCreated > 0);
        }

        // Second run — should create nothing
        using (var genCtx = _factory.CreateContext())
        {
            var handler = new GenerateEditionsForSeasonCommandHandler(genCtx, _scheduleEngine, _cacheInvalidator);
            var result = await handler.Handle(new GenerateEditionsForSeasonCommand(
                EventId: ev.Id,
                From: new DateOnly(2025, 10, 1),
                To: new DateOnly(2025, 12, 31),
                SeasonStartMonth: 10
            ), CancellationToken.None);
            Assert.Empty(result.EditionIds);
            Assert.Equal(0, result.RacesCreated);
        }

        // Verify still only 1 edition
        using var verifyCtx = _factory.CreateContext();
        var editions = verifyCtx.EventEditions.Where(e => e.EventId == ev.Id).ToList();
        Assert.Single(editions);
    }

    // ─── GetEventsQuery ───

    [Fact]
    public async Task GetEvents_ReturnsAllConfirmed()
    {
        var confirmed = CreateTestEvent("Confirmed Event");
        var hidden = CreateTestEvent("Hidden Event");
        hidden.Slug = "hidden-event";
        hidden.Status = EventStatus.Hidden;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.AddRange(confirmed, hidden);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: false), CancellationToken.None);

        Assert.Single(result);
        Assert.Equal("Confirmed Event", result[0].Name);
    }

    [Fact]
    public async Task GetEvents_IncludesHidden_WhenRequested()
    {
        var confirmed = CreateTestEvent("Confirmed Event");
        var hidden = CreateTestEvent("Hidden Event");
        hidden.Slug = "hidden-event";
        hidden.Status = EventStatus.Hidden;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.AddRange(confirmed, hidden);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        Assert.Equal(2, result.Count);
    }

    [Fact]
    public async Task GetEvents_ComputesNextDate_FromEdition()
    {
        var ev = CreateTestEvent();
        var futureDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(30));
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = futureDate.Year,
            Date = futureDate,
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        Assert.Single(result);
        Assert.NotNull(result[0].NextEditionDate);
        Assert.NotNull(result[0].DaysUntil);
    }

    [Fact]
    public async Task GetEvents_RegistrationCloses_RoundTripsFromEditionToDto()
    {
        var ev = CreateTestEvent();
        var futureDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(30));
        var registrationCloses = new DateTime(2026, 6, 1, 0, 0, 0, DateTimeKind.Utc);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = futureDate.Year,
            Date = futureDate,
            RegistrationStatus = RegistrationStatus.Open,
            RegistrationCloses = registrationCloses,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(registrationCloses, dto.RegistrationCloses);
    }

    // #1926 review round 3: EventSummaryDto previously had no RegistrationOpens property at all —
    // GetEventsQuery's `new EventSummaryDto(...)` call never passed one, so the frontend's
    // registrationOpens field (typed on EventDto but never populated by the real API) was dead
    // against production data. Mirrors the RegistrationCloses round-trip test above.
    [Fact]
    public async Task GetEvents_RegistrationOpens_RoundTripsFromEditionToDto()
    {
        var ev = CreateTestEvent();
        var futureDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(30));
        var registrationOpens = new DateTime(2026, 5, 1, 0, 0, 0, DateTimeKind.Utc);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = futureDate.Year,
            Date = futureDate,
            RegistrationStatus = RegistrationStatus.NotStarted,
            RegistrationOpens = registrationOpens,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(registrationOpens, dto.RegistrationOpens);
    }

    // ─── GetEventQuery (by slug) ───

    [Fact]
    public async Task GetEvent_BySlug_ReturnsWithEditionsAndRaces()
    {
        var ev = CreateTestEvent("Laugavegur Ultra");
        ev.Slug = "laugavegur-ultra";

        var trail = CreateTestTrail();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            TrailId = trail.Id,
            Name = "55K Ultra",
            DistanceLabel = "55 km",
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("laugavegur-ultra"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal("Laugavegur Ultra", result!.Name);
        Assert.Single(result.Editions);
        Assert.Single(result.Editions[0].Races);
        Assert.Equal("55K Ultra", result.Editions[0].Races[0].Name);
        Assert.Equal(trail.Name, result.Editions[0].Races[0].TrailName);
    }

    [Fact]
    public async Task GetEvent_BySlug_WithLocation_PopulatesLocationType()
    {
        // #1419: EventDetailDto must carry LocationType the same way EventSummaryDto does
        // (GetEventsQuery), so admin TS callers typed on the shared base don't get undefined
        // at runtime where the type promises a value.
        var location = new Location
        {
            Name = "Test Location",
            Slug = $"test-location-{Guid.NewGuid():N}",
            Type = LocationType.Region,
            CreatedBy = "seed-user",
        };
        var ev = CreateTestEvent("Location Typed Event");
        ev.Slug = "location-typed-event";
        ev.LocationId = location.Id;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Locations.Add(location);
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("location-typed-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(LocationType.Region.ToString(), result!.LocationType);
    }

    [Fact]
    public async Task GetEvent_BySlug_WithoutLocation_LocationTypeIsNull()
    {
        var ev = CreateTestEvent("No Location Event");
        ev.Slug = "no-location-event";

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("no-location-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Null(result!.LocationType);
    }

    [Fact]
    public async Task GetEvent_BySlug_WithLocation_PopulatesLocationSlug()
    {
        // #1829: EventDetailDto must carry LocationSlug the same way it already carries
        // OrganizerSlug, so the public location chip has a navigation target.
        var location = new Location
        {
            Name = "Test Location",
            Slug = $"test-location-{Guid.NewGuid():N}",
            Type = LocationType.Region,
            CreatedBy = "seed-user",
        };
        var ev = CreateTestEvent("Location Slugged Event");
        ev.Slug = "location-slugged-event";
        ev.LocationId = location.Id;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Locations.Add(location);
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("location-slugged-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(location.Slug, result!.LocationSlug);
    }

    [Fact]
    public async Task GetEvent_BySlug_WithoutLocation_LocationSlugIsNull()
    {
        var ev = CreateTestEvent("No Location Slug Event");
        ev.Slug = "no-location-slug-event";

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("no-location-slug-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Null(result!.LocationSlug);
    }

    [Fact]
    public async Task GetPublicEvent_BySlug_WithLocation_PopulatesLocationSlug()
    {
        // Mirrors GetEvent_BySlug_WithLocation_PopulatesLocationSlug for the public-facing
        // DTO/handler pair (#1829) — the public events/{slug} endpoint is the one actually
        // consumed by CompetitionDetailPage's location chip.
        var location = new Location
        {
            Name = "Public Test Location",
            Slug = $"public-test-location-{Guid.NewGuid():N}",
            Type = LocationType.Region,
            CreatedBy = "seed-user",
        };
        var ev = CreateTestEvent("Public Location Slugged Event");
        ev.Slug = "public-location-slugged-event";
        ev.LocationId = location.Id;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Locations.Add(location);
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetPublicEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetPublicEventQuery("public-location-slugged-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(location.Slug, result!.LocationSlug);
    }

    [Fact]
    public async Task GetPublicEvent_BySlug_WithoutLocation_LocationSlugIsNull()
    {
        var ev = CreateTestEvent("No Public Location Slug Event");
        ev.Slug = "no-public-location-slug-event";

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetPublicEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetPublicEventQuery("no-public-location-slug-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Null(result!.LocationSlug);
    }

    [Fact]
    public async Task GetEvent_NonExistentSlug_ReturnsNull()
    {
        using var ctx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(ctx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("does-not-exist"), CancellationToken.None);
        Assert.Null(result);
    }

    [Fact]
    public async Task GetEvent_BySlug_PublicPath_NeedsReviewFalseEvenWhenEditionFlagged()
    {
        // Public path (IncludeHidden: false, the anonymous caller default) must never leak the
        // internal admin bookmark flag, regardless of the underlying edition value.
        var ev = CreateTestEvent("Flagged Edition Event");
        ev.Slug = "flagged-edition-event";
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = true;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("flagged-edition-event"), CancellationToken.None);

        Assert.NotNull(result);
        var editionDto = Assert.Single(result!.Editions);
        Assert.False(editionDto.NeedsReview);
    }

    [Fact]
    public async Task GetEvent_BySlug_AdminPath_NeedsReviewTrueWhenEditionFlagged()
    {
        // Admin path (IncludeHidden: true) — the real per-edition value must come through.
        var ev = CreateTestEvent("Admin Flagged Edition Event");
        ev.Slug = "admin-flagged-edition-event";
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = true;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("admin-flagged-edition-event", IncludeHidden: true), CancellationToken.None);

        Assert.NotNull(result);
        var editionDto = Assert.Single(result!.Editions);
        Assert.True(editionDto.NeedsReview);
    }

    // ─── #1562: RaceDto admin/public split ───
    // GetPublicEventQuery/GetPublicEventQueryHandler back only the public
    // GET /api/v1/events/{slug} endpoint; GetEventQuery (IncludeHidden: true) remains the
    // admin path. Both share EventDetailComputer — these tests assert the one thing that
    // must differ between them: which four RaceDto fields make it into the response.

    [Fact]
    public async Task GetPublicEventQuery_BySlug_RaceShapeOmitsAdminOnlyFields()
    {
        var ev = CreateTestEvent("Public Split Event");
        ev.Slug = "public-split-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "10K",
            DistanceLabel = "10 km",
            DistanceLabelEn = "10 km (en)",
            RegistrationOpensMinutesBeforeRace = 30,
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetPublicEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetPublicEventQuery("public-split-event"), CancellationToken.None);

        Assert.NotNull(result);
        var raceDto = Assert.Single(Assert.Single(result!.Editions).Races);
        // Fields that must survive the split, unchanged.
        Assert.Equal("10K", raceDto.Name);
        Assert.Equal("10 km", raceDto.DistanceLabel);

        // RacePublicDto must never gain these back — reflection guards against the shape
        // silently regaining a field if someone copies it from RaceDto later.
        var raceDtoType = raceDto.GetType();
        Assert.Equal(nameof(RacePublicDto), raceDtoType.Name);
        Assert.Null(raceDtoType.GetProperty("DistanceLabelEn"));
        Assert.Null(raceDtoType.GetProperty("ResultType"));
        Assert.Null(raceDtoType.GetProperty("TranslationHashes"));
        Assert.Null(raceDtoType.GetProperty("RegistrationOpensMinutesBeforeRace"));
    }

    [Fact]
    public async Task GetEventQuery_AdminPath_RaceShapeStillIncludesAllFields()
    {
        var ev = CreateTestEvent("Admin Split Event");
        ev.Slug = "admin-split-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "10K",
            DistanceLabel = "10 km",
            DistanceLabelEn = "10 km (en)",
            RegistrationOpensMinutesBeforeRace = 30,
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(
            new GetEventQuery("admin-split-event", IncludeHidden: true), CancellationToken.None);

        Assert.NotNull(result);
        var raceDto = Assert.Single(Assert.Single(result!.Editions).Races);
        Assert.Equal("10 km (en)", raceDto.DistanceLabelEn);
        Assert.Equal(30, raceDto.RegistrationOpensMinutesBeforeRace);
        Assert.Equal(ResultType.Time.ToString(), raceDto.ResultType);
    }

    // ─── GetEventQuery — live-derived edition dates / next date (#1320) ───
    // GetEventsQuery already derives a Series edition's Date/EndDate live from its races
    // (ComputeEffectiveEditionDates, #1070); GetEventQuery (this single-event handler) never got
    // the same wiring, so its editions[].endDate stayed null and its next-date comparison only
    // ever checked the edition's raw (and, for Series, unused) Date column against today — missing
    // a later race in the same edition that's still upcoming once the first race has passed.

    [Fact]
    public async Task GetEvent_BySlug_SeriesEdition_LaterRaceStillUpcoming_NextEditionDateIsThatRaceNotScheduleRuleFallback()
    {
        var ev = CreateTestEvent("Vidavangshlaup Framfara");
        ev.Slug = "vidavangshlaup-framfara";
        ev.Type = EventType.Series;
        // A stale, unrelated schedule rule — same shape as the live bug report — must never win
        // over a real upcoming race once the fix is in.
        ev.ScheduleRule = new ScheduleRule { Type = ScheduleType.Fixed, Date = new DateOnly(2027, 9, 25) };
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            // No stored Date/EndDate — Series editions with dated races derive live from races.
            RegistrationStatus = RegistrationStatus.Open,
        };
        var pastRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Already Run",
            SortOrder = 0,
            DateOfRace = today.AddDays(-9),
            Status = RaceStatus.Completed,
        };
        var upcomingRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Still To Come",
            SortOrder = 1,
            DateOfRace = today.AddDays(19),
            Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(pastRace, upcomingRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("vidavangshlaup-framfara"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(today.AddDays(19), result!.NextEditionDate);

        var editionDto = Assert.Single(result.Editions);
        Assert.Equal(today.AddDays(-9), editionDto.Date);
        Assert.Equal(today.AddDays(19), editionDto.EndDate);
    }

    // ─── GetEventQuery — dateless edition with a future EndDate must not surface as "next" (#1327) ───
    // ResolveNextEditionDate's (EndDate ?? Date) boundary fix for #1320 accidentally let a Date ==
    // null, EndDate-set edition qualify as "next" too, even though ongoingEdition/relevantEdition
    // below both require EffDate(ed).HasValue and so never treat that same edition as current or
    // upcoming — NextEditionDate and the relevantEdition-derived EditionStatus must agree.

    [Fact]
    public async Task GetEvent_BySlug_DatelessEditionWithFutureEndDate_NextEditionDateAndEditionStatusAgree()
    {
        var ev = CreateTestEvent("Dateless Edition Event");
        ev.Slug = "dateless-edition-event";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = null,
            EndDate = today.AddDays(30),
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("dateless-edition-event"), CancellationToken.None);

        Assert.NotNull(result);
        // Neither NextEditionDate nor EditionStatus may resolve to this dateless edition — with no
        // ScheduleRule to fall back to, NextEditionDate is null and relevantEdition is null too.
        Assert.Null(result!.NextEditionDate);
        Assert.Null(result.EditionStatus);
    }

    // ─── GetEventQuery — Primary race / elevation profile card treatment (#927) ───
    // Reimplements the same "primary race" selection as GetEditionsHistoryQueryHandler.BuildRow
    // (#806/#815, see EditionsHistoryHandlerTests) against EventEditionDto instead of
    // EditionHistoryRowDto — the two queries' edition shapes differ, so this is exercised
    // separately rather than shared.

    [Fact]
    public async Task GetEvent_MultipleRaces_PrimaryFieldsComeFromTheLongestLinkedTrail()
    {
        var ev = CreateTestEvent("Mixed Trail Lengths Event");
        ev.Slug = "mixed-trail-lengths-event";
        var edition = CreateTestEdition(ev.Id);
        var shortTrail = CreateTestTrail("Short Loop", length: 5000, terrainType: TerrainType.Flat, elevationProfile: [10, 12, 11]);
        var longTrail = CreateTestTrail("Long Ridge", length: 42000, terrainType: TerrainType.Mountainous, elevationProfile: [100, 250, 400, 180]);
        var shortRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = shortTrail.Id, Name = "5K", DistanceLabel = "5K", SortOrder = 0 };
        var longRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = longTrail.Id, Name = "42K", DistanceLabel = "42K", SortOrder = 1 };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Trails.AddRange(shortTrail, longTrail);
            ctx.Races.AddRange(shortRace, longRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("mixed-trail-lengths-event"), CancellationToken.None);

        Assert.NotNull(result);
        var editionDto = Assert.Single(result!.Editions);
        Assert.Equal("Mountainous", editionDto.PrimaryTerrainType);
        Assert.Equal(longTrail.ElevationProfile, editionDto.PrimaryElevationProfile);
    }

    [Fact]
    public async Task GetEvent_NoRaceLinkedToAnyTrail_PrimaryFieldsAreBothNull()
    {
        var ev = CreateTestEvent("No Trail Linked Event");
        ev.Slug = "no-trail-linked-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = null, Name = "10K", DistanceLabel = "10K", SortOrder = 0 };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("no-trail-linked-event"), CancellationToken.None);

        Assert.NotNull(result);
        var editionDto = Assert.Single(result!.Editions);
        Assert.Null(editionDto.PrimaryTerrainType);
        Assert.Null(editionDto.PrimaryElevationProfile);
    }

    [Fact]
    public async Task GetEvent_TwoRacesWithEqualTrailLength_PrimaryRaceTiebreakIsDeterministicByRaceId()
    {
        // #815-style tiebreak: when linked trails tie on Length, the primary race must be chosen
        // by a deterministic secondary key (Race.Id), not by ed.Races' unordered load order.
        var ev = CreateTestEvent("Equal Length Tiebreak Event");
        ev.Slug = "equal-length-tiebreak-event";
        var edition = CreateTestEdition(ev.Id);
        var trailA = CreateTestTrail("Trail A", length: 21000, terrainType: TerrainType.Flat, elevationProfile: [1, 2, 3]);
        var trailB = CreateTestTrail("Trail B", length: 21000, terrainType: TerrainType.Mountainous, elevationProfile: [4, 5, 6]);
        var raceA = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = trailA.Id, Name = "21K A", DistanceLabel = "21K", SortOrder = 0 };
        var raceB = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = trailB.Id, Name = "21K B", DistanceLabel = "21K", SortOrder = 1 };

        var (expectedTrail, otherTrail) = raceA.Id.CompareTo(raceB.Id) < 0
            ? (trailA, trailB)
            : (trailB, trailA);

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Trails.AddRange(trailA, trailB);
            ctx.Races.AddRange(raceA, raceB);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("equal-length-tiebreak-event"), CancellationToken.None);

        Assert.NotNull(result);
        var editionDto = Assert.Single(result!.Editions);
        Assert.Equal(expectedTrail.TerrainType.ToString(), editionDto.PrimaryTerrainType);
        Assert.Equal(expectedTrail.ElevationProfile, editionDto.PrimaryElevationProfile);
        Assert.NotEqual(otherTrail.ElevationProfile, editionDto.PrimaryElevationProfile);
    }

    [Fact]
    public async Task GetEvent_HiddenRaceWithLongerTrail_ExcludedFromPrimaryRaceSelection()
    {
        // Regression mirroring EditionsHistoryHandlerTests.History_ExcludesHiddenRace_FromDistanceAggregation:
        // a Hidden race isn't shown anywhere else on this page, so its trail must never win primary-race
        // selection just because it happens to be the longest — even though its trail is longer (and
        // more visually distinct: Mountainous vs Flat) than the one visible race actually links to.
        var ev = CreateTestEvent("Hidden Race Longer Trail Event");
        ev.Slug = "hidden-race-longer-trail-event";
        var edition = CreateTestEdition(ev.Id);
        var visibleTrail = CreateTestTrail("Visible Trail", length: 10000, terrainType: TerrainType.Flat, elevationProfile: [5, 6, 7]);
        var hiddenTrail = CreateTestTrail("Hidden Trail", length: 30000, terrainType: TerrainType.Mountainous, elevationProfile: [500, 600, 700]);
        var visibleRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = visibleTrail.Id, Name = "10K", DistanceLabel = "10K", SortOrder = 0, Status = RaceStatus.Active };
        var hiddenRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, TrailId = hiddenTrail.Id, Name = "Hidden 30K", DistanceLabel = "30K", SortOrder = 1, Status = RaceStatus.Hidden };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Trails.AddRange(visibleTrail, hiddenTrail);
            ctx.Races.AddRange(visibleRace, hiddenRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("hidden-race-longer-trail-event"), CancellationToken.None);

        Assert.NotNull(result);
        var editionDto = Assert.Single(result!.Editions);
        Assert.Equal("Flat", editionDto.PrimaryTerrainType);
        Assert.Equal(visibleTrail.ElevationProfile, editionDto.PrimaryElevationProfile);
        Assert.NotEqual(hiddenTrail.ElevationProfile, editionDto.PrimaryElevationProfile);
    }

    // ─── GetEventCalendarQuery ───

    [Fact]
    public async Task GetEventCalendar_ReturnsEditionsInRange()
    {
        var ev = CreateTestEvent();
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2025,
            Date = new DateOnly(2025, 7, 12),
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventCalendarQueryHandler(queryCtx, _memoryCache);
        var result = await handler.Handle(
            new GetEventCalendarQuery(new DateOnly(2025, 7, 1), new DateOnly(2025, 7, 31)),
            CancellationToken.None);

        Assert.Single(result);
        Assert.Equal(new DateOnly(2025, 7, 12), result[0].Date);
        Assert.Single(result[0].Events);
    }

    [Fact]
    public async Task GetEventCalendar_ExcludesHiddenEvents()
    {
        var ev = CreateTestEvent();
        ev.Status = EventStatus.Hidden;
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2025,
            Date = new DateOnly(2025, 7, 12),
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventCalendarQueryHandler(queryCtx, _memoryCache);
        var result = await handler.Handle(
            new GetEventCalendarQuery(new DateOnly(2025, 7, 1), new DateOnly(2025, 7, 31)),
            CancellationToken.None);

        Assert.Empty(result);
    }

    // ─── Recently Completed (DaysUntil negative) ───

    [Fact]
    public async Task GetEvents_RecentlyCompleted_ReturnsNegativeDaysUntil()
    {
        var ev = CreateTestEvent("Yesterday Race");
        ev.Slug = "yesterday-race";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var pastDate = today.AddDays(-1);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = pastDate.Year,
            Date = pastDate,
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(-1, dto.DaysUntil);
        Assert.Equal(pastDate, dto.DisplayDate);
    }

    [Fact]
    public async Task GetEvents_RecentlyCompleted_3DayBoundary()
    {
        var ev = CreateTestEvent("Three Days Ago");
        ev.Slug = "three-days-ago";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var pastDate = today.AddDays(-3);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = pastDate.Year,
            Date = pastDate,
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(-3, dto.DaysUntil);
        Assert.Equal(pastDate, dto.DisplayDate);
    }

    [Fact]
    public async Task GetEvents_RecentlyCompleted_BeyondBoundary_ReturnsNull()
    {
        var ev = CreateTestEvent("Four Days Ago");
        ev.Slug = "four-days-ago";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var pastDate = today.AddDays(-4);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = pastDate.Year,
            Date = pastDate,
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.DaysUntil);
        Assert.Null(dto.DisplayDate);
    }

    [Fact]
    public async Task GetEvents_RecentlyCompleted_CancelledEvent_NotMarkedAsCompleted()
    {
        var ev = CreateTestEvent("Cancelled Yesterday");
        ev.Slug = "cancelled-yesterday";
        ev.Status = EventStatus.Cancelled;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var pastDate = today.AddDays(-1);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = pastDate.Year,
            Date = pastDate,
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.DaysUntil);
        Assert.Null(dto.DisplayDate);
    }

    [Fact]
    public async Task GetEvents_RecentlyCompleted_WithScheduleRule_StillShowsNegative()
    {
        var ev = CreateTestEvent("Annual Race");
        ev.Slug = "annual-race";
        // Has a schedule rule that would generate future dates
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var pastDate = today.AddDays(-1);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = pastDate.Year,
            Date = pastDate,
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(-1, dto.DaysUntil);
        Assert.Equal(pastDate, dto.DisplayDate);
        // NextEditionDate should still be a future date (from schedule rule)
        Assert.NotNull(dto.NextEditionDate);
        Assert.True(dto.NextEditionDate > pastDate);
    }

    // ─── Multi-day event: EndDate logic ───

    [Fact]
    public async Task GetEvents_OngoingMultiDay_ReturnsDaysUntilZero()
    {
        var ev = CreateTestEvent("Multi Day Race");
        ev.Slug = "multi-day-race";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-1),    // started yesterday
            EndDate = today.AddDays(1),  // ends tomorrow
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(0, dto.DaysUntil);
        Assert.Equal(edition.Date, dto.DisplayDate);
        Assert.True(dto.HasFutureEdition);
    }

    [Fact]
    public async Task GetEvents_OngoingMultiDay_LastDay_ReturnsDaysUntilZero()
    {
        var ev = CreateTestEvent("Last Day Race");
        ev.Slug = "last-day-race";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-2),  // started 2 days ago
            EndDate = today,           // ends today
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(0, dto.DaysUntil);
        Assert.Equal(edition.Date, dto.DisplayDate);
        Assert.True(dto.HasFutureEdition);
    }

    [Fact]
    public async Task GetEvents_MultiDay_RecentlyCompleted_UsesDaysSinceEndDate()
    {
        var ev = CreateTestEvent("Just Finished Race");
        ev.Slug = "just-finished-race";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-3),   // started 3 days ago
            EndDate = today.AddDays(-1), // ended yesterday
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(-1, dto.DaysUntil);                    // days since EndDate
        Assert.Equal(edition.Date, dto.DisplayDate);         // displayDate = start date, not end
        Assert.Equal(edition.EndDate, dto.EndDisplayDate);
    }

    [Fact]
    public async Task GetEvents_MultiDay_EndedTooLongAgo_NullDaysUntil()
    {
        var ev = CreateTestEvent("Old Multi Day");
        ev.Slug = "old-multi-day";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-7),
            EndDate = today.AddDays(-4),  // ended 4 days ago — beyond 3-day window
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.DaysUntil);
        Assert.Null(dto.DisplayDate);
    }

    [Fact]
    public async Task GetEvents_HasFutureEdition_TrueForDatelessEditionInCurrentYear()
    {
        var ev = CreateTestEvent("Dateless Edition");
        ev.Slug = "dateless-edition";
        ev.ScheduleRule = null;
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = DateOnly.FromDateTime(DateTime.UtcNow).Year,
            Date = null,   // no date set yet
            EndDate = null,
            RegistrationStatus = RegistrationStatus.NotStarted,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.True(dto.HasFutureEdition);
    }

    [Fact]
    public async Task GetEvents_HasFutureEdition_FalseForDatelessEditionInPastYear()
    {
        var ev = CreateTestEvent("Old Dateless");
        ev.Slug = "old-dateless";
        ev.ScheduleRule = null;
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = DateOnly.FromDateTime(DateTime.UtcNow).Year - 1,
            Date = null,
            EndDate = null,
            RegistrationStatus = RegistrationStatus.NotStarted,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.False(dto.HasFutureEdition);
    }

    // ─── GetEventsQuery — Series race-level recently-completed (#1244) ───
    //
    // A Series event's season edition reads as "ongoing" for its entire span (see ongoingEdition
    // above), so the edition-level recentlyCompleted/mostRecentPast computation (gated on
    // ongoingEdition == null) can never fire for an individual race within that span. These tests
    // cover RecentlyCompletedSeriesRace, which mirrors that pattern at race granularity instead,
    // independent of ongoingEdition.

    [Fact]
    public async Task GetEvents_Series_RecentlyCompletedRace_PopulatedWhileSeasonStillOngoing()
    {
        var ev = CreateTestEvent("Powerade vetrarhlaupin");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-3),   // season started months ago
            EndDate = today.AddMonths(3), // season continues for months yet — ongoingEdition applies
            RegistrationStatus = RegistrationStatus.Open,
        };
        var justRaced = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 1",
            SortOrder = 0,
            DateOfRace = today.AddDays(-1),
            Status = RaceStatus.Completed,
        };
        var nextUp = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 2",
            SortOrder = 1,
            DateOfRace = today.AddDays(7),
            Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(justRaced, nextUp);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        // Edition-level fields stay "ongoing", untouched by this feature (isOngoingPastDayTwo's
        // documented behavior) — the season as a whole is still in progress.
        Assert.Equal(0, dto.DaysUntil);
        Assert.NotNull(dto.RecentlyCompletedSeriesRace);
        Assert.Equal(justRaced.Id, dto.RecentlyCompletedSeriesRace!.RaceId);
        Assert.Equal("Hlaup 1", dto.RecentlyCompletedSeriesRace.RaceName);
        Assert.Equal(justRaced.DateOfRace, dto.RecentlyCompletedSeriesRace.DateOfRace);
    }

    [Fact]
    public async Task GetEvents_Series_RecentlyCompletedRace_3DayBoundary()
    {
        var ev = CreateTestEvent("Three Day Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-3),
            EndDate = today.AddMonths(3),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 1",
            SortOrder = 0,
            DateOfRace = today.AddDays(-3),
            Status = RaceStatus.Completed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.NotNull(dto.RecentlyCompletedSeriesRace);
        Assert.Equal(race.Id, dto.RecentlyCompletedSeriesRace!.RaceId);
    }

    // ─── GetEventsQuery — SeriesRaceDto.TrailElevationGain (#1509) ───

    [Fact]
    public async Task GetEvents_SeriesRaces_PopulatesTrailElevationGain_FromLinkedTrail()
    {
        var ev = CreateTestEvent("Powerade vetrarhlaupin");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var trail = CreateTestTrail("Hlaup 1 Trail"); // ElevationGain: 2500 (CreateTestTrail default)
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-1),
            EndDate = today.AddMonths(1),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            TrailId = trail.Id,
            Name = "Hlaup 1",
            SortOrder = 0,
            DateOfRace = today.AddDays(7),
            Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        var seriesRace = Assert.Single(dto.SeriesRaces!);
        Assert.Equal(trail.ElevationGain, seriesRace.TrailElevationGain);
    }

    [Fact]
    public async Task GetEvents_SeriesRaces_NoLinkedTrail_TrailElevationGainIsNull()
    {
        var ev = CreateTestEvent("Trailless Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-1),
            EndDate = today.AddMonths(1),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 1",
            DistanceLabel = "10 km",
            SortOrder = 0,
            DateOfRace = today.AddDays(7),
            Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        var seriesRace = Assert.Single(dto.SeriesRaces!);
        Assert.Null(seriesRace.TrailElevationGain);
    }

    [Fact]
    public async Task GetEvents_Series_RecentlyCompletedRace_PopulatesTrailElevationGain()
    {
        var ev = CreateTestEvent("Just Raced Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var trail = CreateTestTrail("Hlaup 1 Trail");
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-3),
            EndDate = today.AddMonths(3),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var justRaced = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            TrailId = trail.Id,
            Name = "Hlaup 1",
            SortOrder = 0,
            DateOfRace = today.AddDays(-1),
            Status = RaceStatus.Completed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(justRaced);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.NotNull(dto.RecentlyCompletedSeriesRace);
        Assert.Equal(trail.ElevationGain, dto.RecentlyCompletedSeriesRace!.TrailElevationGain);
    }

    [Fact]
    public async Task GetEvents_Series_RecentlyCompletedRace_BeyondBoundary_ReturnsNull()
    {
        var ev = CreateTestEvent("Four Day Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-3),
            EndDate = today.AddMonths(3),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 1",
            SortOrder = 0,
            DateOfRace = today.AddDays(-4),
            Status = RaceStatus.Completed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.RecentlyCompletedSeriesRace);
    }

    [Fact]
    public async Task GetEvents_Series_RecentlyCompletedRace_IgnoresCancelledRace()
    {
        var ev = CreateTestEvent("Cancelled Heat Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-3),
            EndDate = today.AddMonths(3),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var cancelledRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Cancelled Heat",
            SortOrder = 0,
            DateOfRace = today.AddDays(-1),
            Status = RaceStatus.Cancelled,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(cancelledRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.RecentlyCompletedSeriesRace);
    }

    [Fact]
    public async Task GetEvents_Series_RecentlyCompletedRace_NullForCancelledEvent()
    {
        var ev = CreateTestEvent("Cancelled Series");
        ev.Type = EventType.Series;
        ev.Status = EventStatus.Cancelled;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddMonths(-3),
            EndDate = today.AddMonths(3),
            RegistrationStatus = RegistrationStatus.Closed,
        };
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 1",
            SortOrder = 0,
            DateOfRace = today.AddDays(-1),
            Status = RaceStatus.Completed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.RecentlyCompletedSeriesRace);
    }

    // ─── GetEventsQuery — Series derived Date/EndDate excludes cancelled races (#1261) ───
    //
    // #1070's live derivation (EditionStatusHelpers.ComputeEffectiveEditionDates) takes the min/max
    // of a Series edition's dated races. Without excluding Cancelled races from that input, a single
    // cancelled race with an outlier date skews the whole derived range, since relevantEdition/
    // nextDate/ongoingEdition selection above all key off EffDate/EffEndDate.

    [Fact]
    public async Task GetEvents_SeriesEdition_CancelledOutlierRace_DoesNotSkewDerivedDisplayDates()
    {
        var ev = CreateTestEvent("Skewed Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            // No stored Date/EndDate — Series editions with dated races derive live from races.
            RegistrationStatus = RegistrationStatus.Open,
        };
        // Cancelled, dated 30 days before today — if counted, this would wrongly become the
        // derived start date and make the edition read as already "ongoing".
        var cancelledOutlier = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Cancelled Heat",
            SortOrder = 0,
            DateOfRace = today.AddDays(-30),
            Status = RaceStatus.Cancelled,
        };
        // The only real (non-cancelled) dated race — 30 days out.
        var activeRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Hlaup 1",
            SortOrder = 1,
            DateOfRace = today.AddDays(30),
            Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(cancelledOutlier, activeRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        // With the cancelled race excluded, the only dated race left is activeRace — Min == Max ==
        // its date, 30 days out, not the cancelled race's -30-day outlier.
        Assert.Equal(today.AddDays(30), dto.DisplayDate);
        Assert.Equal(today.AddDays(30), dto.EndDisplayDate);
        Assert.Equal(30, dto.DaysUntil);
    }

    [Fact]
    public async Task GetEvents_SeriesEdition_EveryDatedRaceCancelled_FallsBackToStoredDates()
    {
        // #1261 edge case: when every dated race is Cancelled, the filtered race-date list is empty,
        // so IsEditionDateDerivedFromRaces (correctly) reads as "not derived" and the edition falls
        // back to its stored Date/EndDate — deliberately chosen over deriving from the cancelled set,
        // matching ComputeEffectiveEditionDates_SeriesWithNoDatedRaces_FallsBackToStoredDates's
        // existing "nothing to derive from" precedent in EditionStatusHelpersTests.
        var ev = CreateTestEvent("All Cancelled Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(100),
            EndDate = today.AddDays(101),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var cancelledRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Cancelled Heat",
            SortOrder = 0,
            DateOfRace = today.AddDays(5),
            Status = RaceStatus.Cancelled,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(cancelledRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(today.AddDays(100), dto.DisplayDate);
        Assert.Equal(today.AddDays(101), dto.EndDisplayDate);
    }

    // ─── GetEventsQuery — live-derived next date for a started-but-not-ended edition (#1320) ───
    // ResolveNextDate (GetEventsQuery's own copy of this logic, pre-#1320) already had EffDate/
    // EffEndDate available via #1070's derivation but still only ever compared EffDate against
    // today — so once a Series edition's first race had passed while a later race in that same
    // edition was still upcoming, it fell through to the (here, deliberately stale) ScheduleRule.

    [Fact]
    public async Task GetEvents_SeriesEdition_LaterRaceStillUpcoming_NextEditionDateIsThatRaceNotScheduleRuleFallback()
    {
        var ev = CreateTestEvent("Vidavangshlaup Framfara Series");
        ev.Type = EventType.Series;
        ev.ScheduleRule = new ScheduleRule { Type = ScheduleType.Fixed, Date = new DateOnly(2027, 9, 25) };
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            // No stored Date/EndDate — Series editions with dated races derive live from races.
            RegistrationStatus = RegistrationStatus.Open,
        };
        var pastRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Already Run",
            SortOrder = 0,
            DateOfRace = today.AddDays(-9),
            Status = RaceStatus.Completed,
        };
        var upcomingRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Still To Come",
            SortOrder = 1,
            DateOfRace = today.AddDays(19),
            Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(pastRace, upcomingRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(today.AddDays(19), dto.NextEditionDate);
        Assert.Equal(today.AddDays(19), dto.EndDisplayDate);
    }

    // ─── GetEventsQuery — dateless edition with a future EndDate must not surface as "next" (#1327) ───
    // Same ResolveNextEditionDate boundary fix as GetEventQuery above — NextEditionDate and the
    // relevantEdition-derived EditionStatus must agree even though this handler keeps its own copy
    // of ongoingEdition/relevantEdition.

    [Fact]
    public async Task GetEvents_DatelessEditionWithFutureEndDate_NextEditionDateAndEditionStatusAgree()
    {
        var ev = CreateTestEvent("Dateless Edition Event List");
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = null,
            EndDate = today.AddDays(30),
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        // Neither NextEditionDate nor EditionStatus may resolve to this dateless edition — with no
        // ScheduleRule to fall back to, NextEditionDate is null and relevantEdition is null too.
        Assert.Null(dto.NextEditionDate);
        Assert.Null(dto.EditionStatus);
    }

    [Fact]
    public async Task GetEvents_NonSeriesEvent_RecentlyCompletedSeriesRace_AlwaysNull()
    {
        // #1244's RecentlyCompletedSeriesRace is Series-only — a plain Race event's existing
        // edition-level recentlyCompleted behavior (DaysUntil/DisplayDate) must be unaffected, and
        // this new field must stay null regardless of how its races are dated.
        var ev = CreateTestEvent("Plain Past Race");
        ev.Type = EventType.Race;
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-1),
            RegistrationStatus = RegistrationStatus.Closed,
        };
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Main Race",
            SortOrder = 0,
            DateOfRace = today.AddDays(-1),
            Status = RaceStatus.Completed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(-1, dto.DaysUntil);
        Assert.Null(dto.RecentlyCompletedSeriesRace);
    }

    // ─── GetEventsQuery — AnyEditionNeedsReview aggregate ───

    [Fact]
    public async Task GetEvents_AnyEditionNeedsReview_TrueWhenAnEditionIsFlagged()
    {
        // Admin path (IncludeHidden: true) — the real aggregate must come through.
        var ev = CreateTestEvent("Needs Review Event");
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = true;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.True(dto.AnyEditionNeedsReview);
    }

    [Fact]
    public async Task GetEvents_AnyEditionNeedsReview_FalseWhenNoEditionIsFlagged()
    {
        // Admin path (IncludeHidden: true) — the real aggregate must come through.
        var ev = CreateTestEvent("No Review Needed Event");
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = false;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.False(dto.AnyEditionNeedsReview);
    }

    [Fact]
    public async Task GetEvents_AnyEditionNeedsReview_TrueWhenOnlyOneOfSeveralEditionsIsFlagged()
    {
        // Admin path (IncludeHidden: true). The aggregate is an OR across all of the event's
        // editions, not just the "relevant" one used elsewhere for distances/registration — a
        // flag on an older, non-relevant edition must still surface here so the admin doesn't
        // lose track of it.
        var ev = CreateTestEvent("Mixed Editions Event");
        var flaggedEdition = CreateTestEdition(ev.Id, year: 2024);
        var unflaggedEdition = CreateTestEdition(ev.Id, year: 2026);
        flaggedEdition.NeedsReview = true;
        unflaggedEdition.NeedsReview = false;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(flaggedEdition);
            ctx.EventEditions.Add(unflaggedEdition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.True(dto.AnyEditionNeedsReview);
    }

    [Fact]
    public async Task GetEvents_AnyEditionNeedsReview_FalseOnPublicPathEvenWhenFlagged()
    {
        // Public path (IncludeHidden: false, the anonymous caller default) must never leak the
        // internal admin bookmark flag, regardless of the underlying edition value.
        var ev = CreateTestEvent("Publicly Flagged Event");
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = true;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.False(dto.AnyEditionNeedsReview);
    }

    // ─── GetEventsQuery — AnyEditionUnconfirmed aggregate ───

    [Fact]
    public async Task GetEvents_AnyEditionUnconfirmed_TrueWhenAnEditionIsUnconfirmed()
    {
        // Admin path (IncludeHidden: true) — the real aggregate must come through.
        var ev = CreateTestEvent("Unconfirmed Edition Event");
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Unconfirmed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.True(dto.AnyEditionUnconfirmed);
    }

    [Fact]
    public async Task GetEvents_AnyEditionUnconfirmed_FalseWhenNoEditionIsUnconfirmed()
    {
        // Admin path (IncludeHidden: true) — the real aggregate must come through.
        var ev = CreateTestEvent("No Unconfirmed Edition Event");
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Confirmed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.False(dto.AnyEditionUnconfirmed);
    }

    [Fact]
    public async Task GetEvents_AnyEditionUnconfirmed_TrueWhenOnlyANonRelevantPastEditionIsUnconfirmed()
    {
        // Admin path (IncludeHidden: true). The aggregate is an OR across all of the event's
        // editions, not just the "relevant" one used elsewhere for distances/registration — an
        // Unconfirmed status on an older, non-relevant edition must still surface here, e.g. an
        // event whose current/future edition is Active but whose past edition was never confirmed.
        var ev = CreateTestEvent("Mixed Status Editions Event");
        var pastUnconfirmedEdition = CreateTestEdition(ev.Id, year: 2024);
        var futureActiveEdition = CreateTestEdition(ev.Id, year: 2026);
        pastUnconfirmedEdition.Status = EditionStatus.Unconfirmed;
        futureActiveEdition.Status = EditionStatus.Confirmed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(pastUnconfirmedEdition);
            ctx.EventEditions.Add(futureActiveEdition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.True(dto.AnyEditionUnconfirmed);
    }

    [Fact]
    public async Task GetEvents_AnyEditionUnconfirmed_FalseOnPublicPathEvenWhenUnconfirmed()
    {
        // Public path (IncludeHidden: false, the anonymous caller default) must never leak the
        // internal admin aggregate, regardless of the underlying edition value.
        var ev = CreateTestEvent("Publicly Unconfirmed Event");
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Unconfirmed;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.False(dto.AnyEditionUnconfirmed);
    }

    [Fact]
    public async Task CreateEdition_StoresEndDate()
    {
        var ev = CreateTestEvent();
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var edCtx = _factory.CreateContext();
        var handler = new CreateEditionCommandHandler(edCtx, _cacheInvalidator);
        var id = await handler.Handle(new CreateEditionCommand(
            EventId: ev.Id,
            Year: 2026,
            Date: new DateOnly(2026, 8, 1),
            EndDate: new DateOnly(2026, 8, 3),
            Title: "2026 Edition",
            RegistrationUrl: null,
            ResultsUrl: null,
            Notes: null,
            RegistrationStatus: "Open",
            TrailId: null
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var edition = verifyCtx.EventEditions.Find(id);
        Assert.NotNull(edition);
        Assert.Equal(new DateOnly(2026, 8, 1), edition!.Date);
        Assert.Equal(new DateOnly(2026, 8, 3), edition.EndDate);
    }

    [Fact]
    public async Task UpdateEdition_StoresEndDate()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2026,
                Date: new DateOnly(2026, 8, 1),
                EndDate: new DateOnly(2026, 8, 3),
                Title: "2026 Multi-Day",
                RegistrationUrl: null,
                ResultsUrl: null,
                Notes: null,
                RegistrationStatus: "Open",
                TrailId: null
            ), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.EventEditions.Find(edition.Id);
        Assert.Equal(new DateOnly(2026, 8, 3), updated!.EndDate);
    }

    [Fact]
    public async Task UpdateEdition_ClearsEndDate_WhenSetToNull()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.EndDate = new DateOnly(2025, 7, 14);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateEditionCommand(
                Id: edition.Id,
                Year: 2025,
                Date: new DateOnly(2025, 7, 12),
                EndDate: null,
                Title: "2025 Edition",
                RegistrationUrl: null,
                ResultsUrl: null,
                Notes: null,
                RegistrationStatus: "Open",
                TrailId: null
            ), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.EventEditions.Find(edition.Id);
        Assert.Null(updated!.EndDate);
    }

    [Fact]
    public async Task GetEventCalendar_MultiDay_AppearsOnEachDay()
    {
        var ev = CreateTestEvent("3-Day Festival");
        ev.Slug = "3-day-festival";
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2025,
            Date = new DateOnly(2025, 8, 1),
            EndDate = new DateOnly(2025, 8, 3),
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventCalendarQueryHandler(queryCtx, _memoryCache);
        var result = await handler.Handle(
            new GetEventCalendarQuery(new DateOnly(2025, 8, 1), new DateOnly(2025, 8, 31)),
            CancellationToken.None);

        Assert.Equal(3, result.Count);
        Assert.Contains(result, d => d.Date == new DateOnly(2025, 8, 1));
        Assert.Contains(result, d => d.Date == new DateOnly(2025, 8, 2));
        Assert.Contains(result, d => d.Date == new DateOnly(2025, 8, 3));
        Assert.All(result, d => Assert.Single(d.Events));
    }

    [Fact]
    public async Task GetEventCalendar_MultiDay_ClipsToRequestRange()
    {
        var ev = CreateTestEvent("Cross-Month Race");
        ev.Slug = "cross-month-race";
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2025,
            Date = new DateOnly(2025, 7, 30),
            EndDate = new DateOnly(2025, 8, 2),
            RegistrationStatus = RegistrationStatus.Open,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventCalendarQueryHandler(queryCtx, _memoryCache);

        // Query only August — should see Aug 1 and Aug 2, not Jul 30/31
        var result = await handler.Handle(
            new GetEventCalendarQuery(new DateOnly(2025, 8, 1), new DateOnly(2025, 8, 31)),
            CancellationToken.None);

        Assert.Equal(2, result.Count);
        Assert.Contains(result, d => d.Date == new DateOnly(2025, 8, 1));
        Assert.Contains(result, d => d.Date == new DateOnly(2025, 8, 2));
        Assert.DoesNotContain(result, d => d.Date.Month == 7);
    }

    [Fact]
    public async Task GetEvent_OngoingMultiDay_ReturnsDaysUntilZero()
    {
        var ev = CreateTestEvent("Ongoing Multi Day");
        ev.Slug = "ongoing-multi-day";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-1),
            EndDate = today.AddDays(1),
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("ongoing-multi-day"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(0, result!.DaysUntil);
        Assert.Equal(edition.Date, result.DisplayDate);
    }

    [Fact]
    public async Task GetEvent_MultiDay_RecentlyCompleted_UsesDaysSinceEndDate()
    {
        var ev = CreateTestEvent("Finished Multi Day");
        ev.Slug = "finished-multi-day";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-3),
            EndDate = today.AddDays(-1),
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("finished-multi-day"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(-1, result!.DaysUntil);
        Assert.Equal(edition.Date, result.DisplayDate);
    }

    // ─── ActivityTypes derived from races ───

    [Fact]
    public async Task GetEvents_ActivityTypes_DerivedFromRaceActivityType()
    {
        var ev = CreateTestEvent("Triathlon");
        ev.Slug = "triathlon";
        var edition = CreateTestEdition(ev.Id);
        var swimRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "1km Swim",
            SortOrder = 0,
            ActivityType = ActivityType.Swim,
        };
        var runRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "10km Run",
            SortOrder = 1,
            ActivityType = ActivityType.Running,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(swimRace, runRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.NotNull(dto.ActivityTypes);
        Assert.Equal(2, dto.ActivityTypes!.Count);
        Assert.Contains("Running", dto.ActivityTypes);
        Assert.Contains("Swim", dto.ActivityTypes);
    }

    [Fact]
    public async Task GetEvents_ActivityTypes_ExcludesCancelledRaces()
    {
        var ev = CreateTestEvent("Mixed Event");
        ev.Slug = "mixed-event";
        var edition = CreateTestEdition(ev.Id);
        var activeRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Trail Run",
            SortOrder = 0,
            ActivityType = ActivityType.TrailRunning,
        };
        var cancelledRace = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Cancelled Swim",
            SortOrder = 1,
            ActivityType = ActivityType.Swim,
            Status = RaceStatus.Cancelled,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(activeRace, cancelledRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.NotNull(dto.ActivityTypes);
        Assert.Single(dto.ActivityTypes!);
        Assert.Contains("TrailRunning", dto.ActivityTypes);
        Assert.DoesNotContain("Swim", dto.ActivityTypes);
    }

    [Fact]
    public async Task GetEvents_ActivityTypes_FallsBackToTrailActivityType()
    {
        var trail = CreateTestTrail();
        trail.ActivityTypeId = ActivityType.Cycling;
        var ev = CreateTestEvent("Cycling Event");
        ev.Slug = "cycling-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            TrailId = trail.Id,
            Name = "Bike Race",
            SortOrder = 0,
            ActivityType = null,  // no explicit override — should fall back to trail
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.NotNull(dto.ActivityTypes);
        Assert.Single(dto.ActivityTypes!);
        Assert.Contains("Cycling", dto.ActivityTypes);
    }

    [Fact]
    public async Task GetEvents_ActivityTypes_Null_WhenNoRacesHaveType()
    {
        var ev = CreateTestEvent("No Type Event");
        ev.Slug = "no-type-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            Name = "Mystery Race",
            SortOrder = 0,
            ActivityType = null,
            TrailId = null,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.ActivityTypes);
    }

    [Fact]
    public async Task GetEvents_OngoingMultiDay_EndDisplayDate_IsSet()
    {
        var ev = CreateTestEvent("Ongoing With EndDate");
        ev.Slug = "ongoing-with-enddate";
        ev.ScheduleRule = null;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var endDate = today.AddDays(2);
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = today.Year,
            Date = today.AddDays(-1),
            EndDate = endDate,
            RegistrationStatus = RegistrationStatus.Closed,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal(0, dto.DaysUntil);
        Assert.Equal(endDate, dto.EndDisplayDate);
    }

    // ─── CancelEditionCommand ───

    [Fact]
    public async Task CancelEdition_CascadesToRacesAndClosesRegistration()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.Open;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CancelEditionCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new CancelEditionCommand(edition.Id), CancellationToken.None);
            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updatedEdition = ctx.EventEditions.Find(edition.Id);
            var updatedRace = ctx.Races.Find(race.Id);
            Assert.Equal(EditionStatus.Cancelled, updatedEdition!.Status);
            Assert.Equal(RegistrationStatus.Closed, updatedEdition.RegistrationStatus);
            Assert.Equal(RaceStatus.Cancelled, updatedRace!.Status);
            Assert.Equal(TicketStatus.Closed, updatedRace.TicketStatus);
        }
    }

    [Fact]
    public async Task CancelEdition_NonExistentEdition_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new CancelEditionCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new CancelEditionCommand(Guid.NewGuid()), CancellationToken.None);
        Assert.False(result);
    }

    [Fact]
    public async Task CancelEdition_LeavesAlreadyCancelledRaceUntouched()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.NotStarted };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CancelEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new CancelEditionCommand(edition.Id), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            var updatedRace = ctx.Races.Find(race.Id);
            Assert.Equal(TicketStatus.NotStarted, updatedRace!.TicketStatus);
        }
    }

    // ─── CompleteEditionCommand ───
    // Issue #741: RaceDayPage and EventDetailPage's "Mark Completed" actions used to resend the
    // generic UpdateEditionCommand PUT with Year/TitleEn/Notes/NotesEn/TrailId hardcoded to null,
    // silently wiping them. CompleteEditionCommand mirrors CancelEditionCommand's narrow shape —
    // it must never touch anything but Status/RegistrationStatus/race fields.

    [Fact]
    public async Task CompleteEdition_LeavesUnrelatedFieldsUnchanged()
    {
        var trail = CreateTestTrail();
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.TitleEn = "2025 Edition (EN)";
        edition.Notes = "Some notes";
        edition.NotesEn = "Some notes (EN)";
        edition.RegistrationUrl = "https://motus.is/register";
        edition.ResultsUrl = "https://timataka.is/results";
        edition.EndDate = edition.Date!.Value.AddDays(1);
        edition.TrailId = trail.Id;
        edition.RegistrationStatus = RegistrationStatus.Open;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CompleteEditionCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new CompleteEditionCommand(edition.Id), CancellationToken.None);
            Assert.True(result);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.EventEditions.Find(edition.Id)!;
        Assert.Equal(EditionStatus.Completed, updated.Status);
        Assert.Equal(RegistrationStatus.Closed, updated.RegistrationStatus);
        Assert.Equal(edition.Year, updated.Year);
        Assert.Equal(edition.Date, updated.Date);
        Assert.Equal(edition.EndDate, updated.EndDate);
        Assert.Equal(edition.Title, updated.Title);
        Assert.Equal(edition.TitleEn, updated.TitleEn);
        Assert.Equal(edition.RegistrationUrl, updated.RegistrationUrl);
        Assert.Equal(edition.ResultsUrl, updated.ResultsUrl);
        Assert.Equal(edition.Notes, updated.Notes);
        Assert.Equal(edition.NotesEn, updated.NotesEn);
        Assert.Equal(edition.TrailId, updated.TrailId);
    }

    [Fact]
    public async Task CompleteEdition_CascadesToActiveRacesOnly()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var activeRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };
        var cancelledRace = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "5K", SortOrder = 1, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.Closed };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(activeRace, cancelledRace);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CompleteEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new CompleteEditionCommand(edition.Id), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(RaceStatus.Completed, verifyCtx.Races.Find(activeRace.Id)!.Status);
        Assert.Equal(RaceStatus.Cancelled, verifyCtx.Races.Find(cancelledRace.Id)!.Status);
    }

    [Fact]
    public async Task CompleteEdition_NonExistentEdition_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new CompleteEditionCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new CompleteEditionCommand(Guid.NewGuid()), CancellationToken.None);
        Assert.False(result);
    }

    // ─── PatchEditionRegistrationStatusCommand ───
    // Narrow endpoint backing the Race Day page's registration-status toggle (single edition and
    // bulk open/close-all) — see issue #741.

    [Fact]
    public async Task PatchEditionRegistrationStatus_LeavesUnrelatedFieldsUnchanged()
    {
        var trail = CreateTestTrail();
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.TitleEn = "2025 Edition (EN)";
        edition.Notes = "Some notes";
        edition.NotesEn = "Some notes (EN)";
        edition.TrailId = trail.Id;
        edition.RegistrationStatus = RegistrationStatus.NotStarted;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new PatchEditionRegistrationStatusCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new PatchEditionRegistrationStatusCommand(edition.Id, "Open"), CancellationToken.None);
            Assert.True(result);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.EventEditions.Find(edition.Id)!;
        Assert.Equal(RegistrationStatus.Open, updated.RegistrationStatus);
        Assert.Equal(edition.Year, updated.Year);
        Assert.Equal(edition.Title, updated.Title);
        Assert.Equal(edition.TitleEn, updated.TitleEn);
        Assert.Equal(edition.Notes, updated.Notes);
        Assert.Equal(edition.NotesEn, updated.NotesEn);
        Assert.Equal(edition.TrailId, updated.TrailId);
    }

    [Fact]
    public async Task PatchEditionRegistrationStatus_InvalidStatus_ReturnsFalse()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var ctx2 = _factory.CreateContext();
        var handler = new PatchEditionRegistrationStatusCommandHandler(ctx2, _cacheInvalidator);
        var result = await handler.Handle(new PatchEditionRegistrationStatusCommand(edition.Id, "NotARealStatus"), CancellationToken.None);
        Assert.False(result);
    }

    [Fact]
    public async Task PatchEditionRegistrationStatus_NonExistentEdition_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new PatchEditionRegistrationStatusCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new PatchEditionRegistrationStatusCommand(Guid.NewGuid(), "Open"), CancellationToken.None);
        Assert.False(result);
    }

    // ─── PatchEditionResultsUrlCommand ───
    // Narrow endpoint backing the Race Day page's results-URL field — see issue #741.

    [Fact]
    public async Task PatchEditionResultsUrl_LeavesUnrelatedFieldsUnchanged()
    {
        var trail = CreateTestTrail();
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.TitleEn = "2025 Edition (EN)";
        edition.Notes = "Some notes";
        edition.NotesEn = "Some notes (EN)";
        edition.TrailId = trail.Id;
        edition.ResultsUrl = null;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new PatchEditionResultsUrlCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new PatchEditionResultsUrlCommand(edition.Id, "https://timataka.is/results"), CancellationToken.None);
            Assert.True(result);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.EventEditions.Find(edition.Id)!;
        Assert.Equal("https://timataka.is/results", updated.ResultsUrl);
        Assert.Equal(edition.Year, updated.Year);
        Assert.Equal(edition.TitleEn, updated.TitleEn);
        Assert.Equal(edition.Notes, updated.Notes);
        Assert.Equal(edition.NotesEn, updated.NotesEn);
        Assert.Equal(edition.TrailId, updated.TrailId);
    }

    [Fact]
    public async Task PatchEditionResultsUrl_NonExistentEdition_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new PatchEditionResultsUrlCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new PatchEditionResultsUrlCommand(Guid.NewGuid(), "https://timataka.is/results"), CancellationToken.None);
        Assert.False(result);
    }

    // ─── PatchEditionRegistrationUrlCommand ───
    // Narrow endpoint backing the Race Day page's registration-URL field — see issue #741.

    [Fact]
    public async Task PatchEditionRegistrationUrl_LeavesUnrelatedFieldsUnchanged()
    {
        var trail = CreateTestTrail();
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.TitleEn = "2025 Edition (EN)";
        edition.Notes = "Some notes";
        edition.NotesEn = "Some notes (EN)";
        edition.TrailId = trail.Id;
        edition.RegistrationUrl = null;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new PatchEditionRegistrationUrlCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new PatchEditionRegistrationUrlCommand(edition.Id, "https://motus.is/register"), CancellationToken.None);
            Assert.True(result);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.EventEditions.Find(edition.Id)!;
        Assert.Equal("https://motus.is/register", updated.RegistrationUrl);
        Assert.Equal(edition.Year, updated.Year);
        Assert.Equal(edition.TitleEn, updated.TitleEn);
        Assert.Equal(edition.Notes, updated.Notes);
        Assert.Equal(edition.NotesEn, updated.NotesEn);
        Assert.Equal(edition.TrailId, updated.TrailId);
    }

    [Fact]
    public async Task PatchEditionRegistrationUrl_NonExistentEdition_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new PatchEditionRegistrationUrlCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new PatchEditionRegistrationUrlCommand(Guid.NewGuid(), "https://motus.is/register"), CancellationToken.None);
        Assert.False(result);
    }

    // ─── UpdateEditionCommand — Status field ───

    private UpdateEditionCommand BuildUpdateEditionCommand(EventEdition edition, string? status) => new(
        Id: edition.Id,
        Year: edition.Year,
        Date: edition.Date,
        EndDate: edition.EndDate,
        Title: edition.Title,
        RegistrationUrl: edition.RegistrationUrl,
        ResultsUrl: edition.ResultsUrl,
        Notes: edition.Notes,
        RegistrationStatus: edition.RegistrationStatus.ToString(),
        TrailId: edition.TrailId,
        Status: status
    );

    [Fact]
    public async Task UpdateEdition_OmittingStatus_LeavesStatusUnchanged()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: null), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Hidden, verifyCtx.EventEditions.Find(edition.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCancelled_CascadesToRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.Open;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Cancelled"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Cancelled, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.Closed, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
        Assert.Equal(RaceStatus.Cancelled, verifyCtx.Races.Find(race.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCancelled_WhenRegistrationIsNotRequired_PreservesNotRequired()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.NotRequired;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Cancelled"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Cancelled, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.NotRequired, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCancelled_WhenRegistrationIsInvitational_PreservesInvitational()
    {
        // Same deliberate-override treatment as NotRequired above — an invitation-only event has
        // nothing to do with a registration window ending, so cancellation must not relabel it Closed.
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.Invitational;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Cancelled"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Cancelled, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.Invitational, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToHidden_DoesNotCascadeRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Hidden"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Hidden, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RaceStatus.Active, verifyCtx.Races.Find(race.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCompleted_CascadesToActiveRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.Open;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Completed"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Completed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.Closed, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
        Assert.Equal(RaceStatus.Completed, verifyCtx.Races.Find(race.Id)!.Status);
        Assert.Equal(TicketStatus.Closed, verifyCtx.Races.Find(race.Id)!.TicketStatus);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCompleted_DoesNotCascadeCancelledRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.Closed };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Completed"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Completed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RaceStatus.Cancelled, verifyCtx.Races.Find(race.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCompleted_WhenAlreadyCompleted_DoesNotRecascade()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Completed;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.Closed };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Completed"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Completed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RaceStatus.Cancelled, verifyCtx.Races.Find(race.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCompleted_WhenRegistrationIsNotRequired_PreservesNotRequired()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.NotRequired;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Completed"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Completed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.NotRequired, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
    }

    [Fact]
    public async Task UpdateEdition_SettingStatusToCompleted_WhenRegistrationIsInvitational_PreservesInvitational()
    {
        // Same deliberate-override treatment as NotRequired above — an invitation-only event
        // concluding must still read "Invitation only," not "Closed."
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.RegistrationStatus = RegistrationStatus.Invitational;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Completed"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Completed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.Invitational, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
    }

    [Fact]
    public async Task UpdateEdition_ReactivatingCancelled_DoesNotReactivateRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Cancelled;
        edition.RegistrationStatus = RegistrationStatus.Closed;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.Closed };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, status: "Confirmed"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Confirmed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RaceStatus.Cancelled, verifyCtx.Races.Find(race.Id)!.Status);
    }

    // ─── UpdateEditionCommand — NeedsReview field ───

    private UpdateEditionCommand BuildUpdateEditionCommand(EventEdition edition, bool? needsReview) => new(
        Id: edition.Id,
        Year: edition.Year,
        Date: edition.Date,
        EndDate: edition.EndDate,
        Title: edition.Title,
        RegistrationUrl: edition.RegistrationUrl,
        ResultsUrl: edition.ResultsUrl,
        Notes: edition.Notes,
        RegistrationStatus: edition.RegistrationStatus.ToString(),
        TrailId: edition.TrailId,
        NeedsReview: needsReview
    );

    [Fact]
    public async Task UpdateEdition_OmittingNeedsReview_LeavesNeedsReviewUnchanged()
    {
        // Mirrors TranslationHealth.tsx's bulk translation-sync PUT: a partial payload that
        // doesn't own this flag must not silently clear a bookmark set from the edit dialog.
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = true;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, needsReview: null), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.True(verifyCtx.EventEditions.Find(edition.Id)!.NeedsReview);
    }

    [Fact]
    public async Task UpdateEdition_SettingNeedsReviewTrue_Persists()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = false;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, needsReview: true), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.True(verifyCtx.EventEditions.Find(edition.Id)!.NeedsReview);
    }

    [Fact]
    public async Task UpdateEdition_SettingNeedsReviewFalse_Persists()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.NeedsReview = true;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEditionCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEditionCommand(edition, needsReview: false), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.False(verifyCtx.EventEditions.Find(edition.Id)!.NeedsReview);
    }

    // ─── UpdateRaceCommand — TicketStatus forced on Cancelled ───

    [Fact]
    public async Task UpdateRace_SettingStatusToCancelled_ForcesTicketStatusClosed()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateRaceCommand(
                Id: race.Id, TrailId: null, Name: race.Name, DistanceLabel: null, CutoffMinutes: null,
                Description: null, Status: "Cancelled", SortOrder: 0, TicketStatus: "SoldOut", ResultType: "Time",
                MaxParticipants: null, ItraPoints: null, CertifiedBy: null, PrizeMoney: 0,
                ChampionshipCategory: null, DateOfRace: null, StartTime: null
            ), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        var updated = verifyCtx.Races.Find(race.Id);
        Assert.Equal(RaceStatus.Cancelled, updated!.Status);
        Assert.Equal(TicketStatus.Closed, updated.TicketStatus);
    }

    [Fact]
    public async Task UpdateRace_NonCancelledStatus_RespectsSubmittedTicketStatus()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateRaceCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new UpdateRaceCommand(
                Id: race.Id, TrailId: null, Name: race.Name, DistanceLabel: null, CutoffMinutes: null,
                Description: null, Status: "Active", SortOrder: 0, TicketStatus: "SoldOut", ResultType: "Time",
                MaxParticipants: null, ItraPoints: null, CertifiedBy: null, PrizeMoney: 0,
                ChampionshipCategory: null, DateOfRace: null, StartTime: null
            ), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(TicketStatus.SoldOut, verifyCtx.Races.Find(race.Id)!.TicketStatus);
    }

    // ─── GetEventsQuery / GetEventQuery — Hidden edition exclusion + rollup fields ───

    [Fact]
    public async Task GetEvents_ExcludesHiddenEdition_WhenNotIncludeHidden()
    {
        var ev = CreateTestEvent("Public Event");
        ev.Slug = "public-event-heh";
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: false), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Null(dto.EditionStatus);
        Assert.False(dto.EditionEffectiveCancelled);
        Assert.Equal(0, dto.EditionCount);
    }

    [Fact]
    public async Task GetEvents_IncludesHiddenEdition_WhenIncludeHiddenTrue()
    {
        var ev = CreateTestEvent("Admin Event");
        ev.Slug = "admin-event-heh";
        var edition = CreateTestEdition(ev.Id);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30);
        edition.Status = EditionStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(IncludeHidden: true), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal("Hidden", dto.EditionStatus);
        Assert.Equal(1, dto.EditionCount);
    }

    [Fact]
    public async Task GetEvents_EditionEffectiveCancelled_TrueWhenAllRacesCancelled()
    {
        var ev = CreateTestEvent("Attrition Event");
        ev.Slug = "attrition-event";
        var edition = CreateTestEdition(ev.Id);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.Closed };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var dto = Assert.Single(result);
        Assert.Equal("Unconfirmed", dto.EditionStatus);
        Assert.True(dto.EditionEffectiveCancelled);
    }

    [Fact]
    public async Task GetEvent_BySlug_ExcludesHiddenEdition_FromEditionsList_WhenNotIncludeHidden()
    {
        var ev = CreateTestEvent("Multi Edition Event");
        ev.Slug = "multi-edition-event";
        var visibleEdition = CreateTestEdition(ev.Id, 2025);
        var hiddenEdition = CreateTestEdition(ev.Id, 2026);
        hiddenEdition.Id = Guid.NewGuid();
        hiddenEdition.Status = EditionStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.AddRange(visibleEdition, hiddenEdition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("multi-edition-event"), CancellationToken.None);

        var edition = Assert.Single(result!.Editions);
        Assert.Equal(visibleEdition.Id, edition.Id);
    }

    [Fact]
    public async Task GetEvent_BySlug_IncludesHiddenEdition_WhenIncludeHiddenTrue()
    {
        var ev = CreateTestEvent("Admin Multi Edition Event");
        ev.Slug = "admin-multi-edition-event";
        var visibleEdition = CreateTestEdition(ev.Id, 2025);
        var hiddenEdition = CreateTestEdition(ev.Id, 2026);
        hiddenEdition.Id = Guid.NewGuid();
        hiddenEdition.Status = EditionStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.AddRange(visibleEdition, hiddenEdition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("admin-multi-edition-event", IncludeHidden: true), CancellationToken.None);

        Assert.Equal(2, result!.Editions.Count);
    }

    [Fact]
    public async Task GetEvent_BySlug_TopLevelEditionStatus_ReflectsRelevantEdition()
    {
        // Regression test: the flattened EditionStatus/EditionEffectiveCancelled fields on
        // EventDetailDto must be populated — this was previously only wired up on the list
        // endpoint (GetEventsQuery), leaving the single-event admin edit page unable to see them.
        var ev = CreateTestEvent("Cancelled Detail Event");
        ev.Slug = "cancelled-detail-event";
        var edition = CreateTestEdition(ev.Id);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30);
        edition.Status = EditionStatus.Cancelled;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("cancelled-detail-event"), CancellationToken.None);

        Assert.Equal("Cancelled", result!.EditionStatus);
        Assert.True(result.EditionEffectiveCancelled);
    }

    [Fact]
    public async Task GetEvent_BySlug_EditionDto_EffectiveCancelled_TrueWhenAllRacesCancelled()
    {
        var ev = CreateTestEvent("Race Attrition Detail Event");
        ev.Slug = "race-attrition-detail-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Cancelled, TicketStatus = TicketStatus.Closed };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("race-attrition-detail-event"), CancellationToken.None);

        var editionDto = Assert.Single(result!.Editions);
        Assert.Equal("Unconfirmed", editionDto.Status);
        Assert.True(editionDto.EffectiveCancelled);
    }

    [Fact]
    public async Task GetEvent_BySlug_RaceDto_ResultType_SurfacesFromEntity()
    {
        var ev = CreateTestEvent("Backyard Ultra Detail Event");
        ev.Slug = "backyard-ultra-detail-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Backyard Ultra", SortOrder = 0, ResultType = ResultType.Laps };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("backyard-ultra-detail-event"), CancellationToken.None);

        var raceDto = Assert.Single(Assert.Single(result!.Editions).Races);
        Assert.Equal("Laps", raceDto.ResultType);
    }

    [Fact]
    public async Task GetAllEventDetails_RaceDto_ResultType_SurfacesFromEntity()
    {
        var ev = CreateTestEvent("Distance Race Admin Detail Event");
        ev.Slug = "distance-race-admin-detail-event";
        var edition = CreateTestEdition(ev.Id);
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "24 Hour Run", SortOrder = 0, ResultType = ResultType.Distance };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var eventDetail = Assert.Single(result);
        var raceDto = Assert.Single(Assert.Single(eventDetail.Editions).Races);
        Assert.Equal("Distance", raceDto.ResultType);
    }

    // ─── GetAllEventDetailsQuery — Series derived Date/EndDate excludes cancelled races (#1261) ───

    [Fact]
    public async Task GetAllEventDetails_SeriesEdition_CancelledOutlierRace_DoesNotSkewDerivedDateRange()
    {
        var ev = CreateTestEvent("Admin Skewed Series");
        ev.Slug = "admin-skewed-series";
        ev.Type = EventType.Series;
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2026,
            RegistrationStatus = RegistrationStatus.Open,
        };
        // Cancelled, dated before both real races — if counted, this would wrongly become the
        // derived start date (edEffDate).
        var cancelledOutlier = new Race
        {
            Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Cancelled Heat", SortOrder = 0,
            DateOfRace = new DateOnly(2026, 1, 1), Status = RaceStatus.Cancelled,
        };
        var raceA = new Race
        {
            Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Leg 1", SortOrder = 1,
            DateOfRace = new DateOnly(2026, 4, 1), Status = RaceStatus.Active,
        };
        var raceB = new Race
        {
            Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Leg 2", SortOrder = 2,
            DateOfRace = new DateOnly(2026, 8, 20), Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.AddRange(cancelledOutlier, raceA, raceB);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var editionDto = Assert.Single(Assert.Single(result).Editions);
        // Min/max of the two non-cancelled races only — the cancelled race's 2026-01-01 outlier
        // must not become the derived start date.
        Assert.Equal(new DateOnly(2026, 4, 1), editionDto.Date);
        Assert.Equal(new DateOnly(2026, 8, 20), editionDto.EndDate);
    }

    [Fact]
    public async Task GetAllEventDetails_SeriesEdition_EveryDatedRaceCancelled_FallsBackToStoredDates()
    {
        // #1261 edge case: with every dated race Cancelled, the filtered race-date list passed to
        // ComputeEffectiveEditionDates is empty, so IsEditionDateDerivedFromRaces reads as "not
        // derived" and the stored Date/EndDate pass through unchanged — deliberately chosen over
        // deriving a range from the cancelled set, which would otherwise show a range for a race
        // day that isn't actually happening.
        var ev = CreateTestEvent("Admin All Cancelled Series");
        ev.Slug = "admin-all-cancelled-series";
        ev.Type = EventType.Series;
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2026,
            Date = new DateOnly(2026, 1, 1),
            EndDate = new DateOnly(2026, 1, 2),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var cancelledRace = new Race
        {
            Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "Cancelled Heat", SortOrder = 0,
            DateOfRace = new DateOnly(2026, 4, 1), Status = RaceStatus.Cancelled,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(cancelledRace);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var editionDto = Assert.Single(Assert.Single(result).Editions);
        Assert.Equal(new DateOnly(2026, 1, 1), editionDto.Date);
        Assert.Equal(new DateOnly(2026, 1, 2), editionDto.EndDate);
    }

    // ─── GetAllEventDetailsQuery — editions ordered by derived date, not stored Date (#1262) ───

    [Fact]
    public async Task GetAllEventDetails_SeriesEvent_OrdersEditionsByDerivedDate_NotStoredDate()
    {
        // #1262: ordering previously used the raw ed.Date, which drifts out of sync with a Series
        // edition's actual race dates — the same drift #1260 already fixed for the Date/EndDate
        // *values* themselves, just not for the ordering that was computed from the stale column
        // a few lines earlier in the same LINQ chain.
        var ev = CreateTestEvent("Drifted Series Order Event");
        ev.Slug = "drifted-series-order-event";
        ev.Type = EventType.Series;

        // Stale/stored Date is earlier than the other edition's, but its actual race happened
        // later — so once ordering uses the derived date, this edition must sort first.
        var editionWithLaterRace = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2026,
            Date = new DateOnly(2026, 1, 1),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var raceForLaterEdition = new Race
        {
            Id = Guid.NewGuid(), EventEditionId = editionWithLaterRace.Id, Name = "Leg 1", SortOrder = 0,
            DateOfRace = new DateOnly(2026, 8, 20), Status = RaceStatus.Active,
        };

        // Stale/stored Date is later than the edition above, but its actual race happened
        // earlier — so once ordering uses the derived date, this edition must sort second.
        var editionWithEarlierRace = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Year = 2025,
            Date = new DateOnly(2026, 6, 1),
            RegistrationStatus = RegistrationStatus.Open,
        };
        var raceForEarlierEdition = new Race
        {
            Id = Guid.NewGuid(), EventEditionId = editionWithEarlierRace.Id, Name = "Leg 1", SortOrder = 0,
            DateOfRace = new DateOnly(2025, 7, 12), Status = RaceStatus.Active,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.AddRange(editionWithLaterRace, editionWithEarlierRace);
            ctx.Races.AddRange(raceForLaterEdition, raceForEarlierEdition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var editions = Assert.Single(result).Editions;
        Assert.Equal(2, editions.Count);
        // Derived dates sort 2026-08-20 then 2025-07-12 — the opposite of the stored-Date order
        // (2026-06-01 then 2026-01-01) — proving the ordering key is the derived date.
        Assert.Equal(editionWithLaterRace.Id, editions[0].Id);
        Assert.Equal(new DateOnly(2026, 8, 20), editions[0].Date);
        Assert.Equal(editionWithEarlierRace.Id, editions[1].Id);
        Assert.Equal(new DateOnly(2025, 7, 12), editions[1].Date);
    }

    [Fact]
    public async Task GetAllEventDetails_NonSeriesEvent_OrdersEditionsByStoredDate_WhenNoDrift()
    {
        // Regression guard: for a non-Series event (or any edition with no stored/derived
        // disagreement), ComputeEffectiveEditionDates falls back to the stored Date unchanged, so
        // the ordering produced by the restructured LINQ chain must match today's behaviour.
        var ev = CreateTestEvent("Undrifted Order Event");
        ev.Slug = "undrifted-order-event";
        ev.Type = EventType.Race;

        var newerEdition = CreateTestEdition(ev.Id, 2026);
        newerEdition.Date = new DateOnly(2026, 7, 11);
        var olderEdition = CreateTestEdition(ev.Id, 2025);
        olderEdition.Date = new DateOnly(2025, 7, 12);

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.AddRange(newerEdition, olderEdition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var editions = Assert.Single(result).Editions;
        Assert.Equal(2, editions.Count);
        Assert.Equal(newerEdition.Id, editions[0].Id);
        Assert.Equal(olderEdition.Id, editions[1].Id);
    }

    // ─── Race trail links vs trail visibility ───
    //
    // Archiving or hiding a trail does not unlink the races that use it, but the public trail
    // page only serves Published/EventOnly. Handing out the slug anyway would render a
    // "View trail" link that 404s, so the public projection must withhold it.

    private async Task<RaceDto> GetRaceDtoForTrail(TrailStatus trailStatus, string slug, bool includeHidden = false)
    {
        var trail = new Trail
        {
            Id = Guid.NewGuid(),
            Name = "Linked Trail",
            Slug = $"linked-trail-{Guid.NewGuid():N}",
            Length = 21000,
            ElevationGain = 500,
            ElevationLoss = 500,
            ActivityTypeId = ActivityType.TrailRunning,
            Status = trailStatus,
            Type = TrailType.PointToPoint,
            Difficulty = Difficulty.Hard,
            Visibility = Visibility.Public,
        };
        var ev = CreateTestEvent($"Trail Link Event {slug}");
        ev.Slug = slug;
        var edition = CreateTestEdition(ev.Id);
        var race = new Race
        {
            Id = Guid.NewGuid(),
            EventEditionId = edition.Id,
            TrailId = trail.Id,
            Name = "Linked Race",
            SortOrder = 0,
        };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Trails.Add(trail);
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery(slug, IncludeHidden: includeHidden), CancellationToken.None);
        return Assert.Single(Assert.Single(result!.Editions).Races);
    }

    [Theory]
    [InlineData(TrailStatus.Published)]
    [InlineData(TrailStatus.EventOnly)]
    public async Task GetEvent_BySlug_RaceDto_ExposesTrailSlug_WhenTrailIsPubliclyVisible(TrailStatus status)
    {
        var raceDto = await GetRaceDtoForTrail(status, $"trail-link-visible-{status}".ToLowerInvariant());
        Assert.NotNull(raceDto.TrailSlug);
    }

    [Theory]
    [InlineData(TrailStatus.Draft)]
    [InlineData(TrailStatus.Archived)]
    [InlineData(TrailStatus.Flagged)]
    public async Task GetEvent_BySlug_RaceDto_WithholdsTrailSlug_WhenTrailIsNotPubliclyVisible(TrailStatus status)
    {
        var raceDto = await GetRaceDtoForTrail(status, $"trail-link-hidden-{status}".ToLowerInvariant());
        Assert.Null(raceDto.TrailSlug);
    }

    [Fact]
    public async Task GetEvent_BySlug_RaceDto_KeepsTrailNameAndDistance_WhenTrailIsArchived()
    {
        // Only the link is withheld — the race's own descriptive data stays accurate.
        var raceDto = await GetRaceDtoForTrail(TrailStatus.Archived, "trail-link-archived-keeps-data");
        Assert.Null(raceDto.TrailSlug);
        Assert.Equal("Linked Trail", raceDto.TrailName);
        Assert.Equal(21000, raceDto.TrailDistanceMeters);
    }

    [Fact]
    public async Task GetEvent_BySlug_RaceDto_ExposesTrailSlug_ForAdmin_EvenWhenArchived()
    {
        // Admin (IncludeHidden) still needs the link to navigate to the trail.
        var raceDto = await GetRaceDtoForTrail(TrailStatus.Archived, "trail-link-archived-admin", includeHidden: true);
        Assert.NotNull(raceDto.TrailSlug);
    }

    [Fact]
    public async Task GetEvent_BySlug_EditionDto_Year_FallsBackToDateYear_WhenYearFieldIsNull()
    {
        // Regression: admins can set Date without filling in the separate Year field. The
        // /events/:slug/history/:year route matches editions by this Year, so it must never be
        // null when a Date is present — this previously caused "Edition not found" for such editions.
        var ev = CreateTestEvent("No Explicit Year Detail Event");
        ev.Slug = "no-explicit-year-detail-event";
        var edition = new EventEdition
        {
            Id = Guid.NewGuid(),
            EventId = ev.Id,
            Date = new DateOnly(2025, 6, 1),
            Year = null,
            Status = EditionStatus.Confirmed,
            RegistrationStatus = RegistrationStatus.Closed,
        };
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("no-explicit-year-detail-event"), CancellationToken.None);

        var editionDto = Assert.Single(result!.Editions);
        Assert.Equal(2025, editionDto.Year);
    }

    [Fact]
    public async Task GetEvent_BySlug_ReturnsNull_ForHiddenEvent_WhenNotIncludeHidden()
    {
        // Security regression: a Hidden-status event must be unreachable via the public
        // GET /api/v1/events/{slug} endpoint, even if the slug is known/guessed.
        var ev = CreateTestEvent("Hidden Detail Event");
        ev.Slug = "hidden-detail-event";
        ev.Status = EventStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("hidden-detail-event"), CancellationToken.None);

        Assert.Null(result);
    }

    [Fact]
    public async Task GetEvent_BySlug_ReturnsEvent_ForHiddenEvent_WhenIncludeHiddenTrue()
    {
        // The admin endpoint (IncludeHidden: true) must keep working unchanged.
        var ev = CreateTestEvent("Hidden Detail Event Admin");
        ev.Slug = "hidden-detail-event-admin";
        ev.Status = EventStatus.Hidden;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("hidden-detail-event-admin", IncludeHidden: true), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal("Hidden", result!.Status);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GetEvent_BySlug_ReturnsEvent_ForUnlistedEvent_RegardlessOfIncludeHidden(bool includeHidden)
    {
        // Unlisted is only excluded from listings (GetEventsQuery) — it must remain reachable
        // by direct link on the public endpoint, unlike Hidden.
        var ev = CreateTestEvent("Unlisted Detail Event");
        ev.Slug = $"unlisted-detail-event-{includeHidden}";
        ev.Status = EventStatus.Unlisted;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery(ev.Slug, IncludeHidden: includeHidden), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal("Unlisted", result!.Status);
    }

    // ─── CancelEventCommand ───

    [Fact]
    public async Task CancelEvent_CascadesToFutureEditionAndItsRaces()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id, year: DateTime.UtcNow.Year + 1);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30);
        edition.Status = EditionStatus.Confirmed;
        edition.RegistrationStatus = RegistrationStatus.Open;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CancelEventCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(new CancelEventCommand(ev.Id), CancellationToken.None);
            Assert.True(result);
        }

        using (var ctx = _factory.CreateContext())
        {
            Assert.Equal(EventStatus.Cancelled, ctx.Events.Find(ev.Id)!.Status);
            var updatedEdition = ctx.EventEditions.Find(edition.Id);
            var updatedRace = ctx.Races.Find(race.Id);
            Assert.Equal(EditionStatus.Cancelled, updatedEdition!.Status);
            Assert.Equal(RegistrationStatus.Closed, updatedEdition.RegistrationStatus);
            Assert.Equal(RaceStatus.Cancelled, updatedRace!.Status);
            Assert.Equal(TicketStatus.Closed, updatedRace.TicketStatus);
        }
    }

    [Fact]
    public async Task CancelEvent_LeavesCompletedEditionUntouched()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Status = EditionStatus.Completed;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CancelEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new CancelEventCommand(ev.Id), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Completed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
    }

    [Fact]
    public async Task CancelEvent_LeavesPastDatedActiveEditionUntouched()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id, year: 2020);
        edition.Date = new DateOnly(2020, 7, 12);
        edition.Status = EditionStatus.Confirmed;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new CancelEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(new CancelEventCommand(ev.Id), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Confirmed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
    }

    [Fact]
    public async Task CancelEvent_NonExistentEvent_ReturnsFalse()
    {
        using var ctx = _factory.CreateContext();
        var handler = new CancelEventCommandHandler(ctx, _cacheInvalidator);
        var result = await handler.Handle(new CancelEventCommand(Guid.NewGuid()), CancellationToken.None);
        Assert.False(result);
    }

    // ─── UpdateEventCommand — Status field cascade ───

    private UpdateEventCommand BuildUpdateEventCommand(Event ev, string status) => new(
        Id: ev.Id,
        Name: ev.Name,
        Slug: null,
        Description: ev.Description,
        Type: ev.Type.ToString(),
        ActivityType: ev.ActivityType.ToString(),
        Status: status,
        OrganizerName: ev.OrganizerName,
        OrganizerWebsite: ev.OrganizerWebsite,
        OrganizerId: null,
        AlertMessage: null,
        AlertSeverity: null,
        LocationId: null,
        ScheduleRule: null,
        SocialLinks: null,
        GpxPointLat: null,
        GpxPointLng: null
    );

    [Fact]
    public async Task UpdateEvent_SettingStatusToCancelled_CascadesToFutureEdition()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30);
        edition.Status = EditionStatus.Confirmed;
        var race = new Race { Id = Guid.NewGuid(), EventEditionId = edition.Id, Name = "10K", SortOrder = 0, Status = RaceStatus.Active, TicketStatus = TicketStatus.Available };

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            ctx.Races.Add(race);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(BuildUpdateEventCommand(ev, "Cancelled"), CancellationToken.None);
            Assert.True(result);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EventStatus.Cancelled, verifyCtx.Events.Find(ev.Id)!.Status);
        Assert.Equal(EditionStatus.Cancelled, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RaceStatus.Cancelled, verifyCtx.Races.Find(race.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEvent_SettingStatusToCancelled_LeavesPastDatedActiveEditionUntouched()
    {
        var ev = CreateTestEvent();
        var edition = CreateTestEdition(ev.Id, year: 2020);
        edition.Date = new DateOnly(2020, 7, 12);
        edition.Status = EditionStatus.Confirmed;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEventCommand(ev, "Cancelled"), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EditionStatus.Confirmed, verifyCtx.EventEditions.Find(edition.Id)!.Status);
    }

    [Fact]
    public async Task UpdateEvent_ReactivatingCancelledEvent_DoesNotCascadeToEditions()
    {
        var ev = CreateTestEvent();
        ev.Status = EventStatus.Cancelled;
        var edition = CreateTestEdition(ev.Id);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30);
        edition.Status = EditionStatus.Cancelled;
        edition.RegistrationStatus = RegistrationStatus.Closed;

        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            var result = await handler.Handle(BuildUpdateEventCommand(ev, "Active"), CancellationToken.None);
            Assert.True(result);
        }

        using var verifyCtx = _factory.CreateContext();
        Assert.Equal(EventStatus.Active, verifyCtx.Events.Find(ev.Id)!.Status);
        // Reactivation must not cascade back — the edition stays exactly as it was left.
        Assert.Equal(EditionStatus.Cancelled, verifyCtx.EventEditions.Find(edition.Id)!.Status);
        Assert.Equal(RegistrationStatus.Closed, verifyCtx.EventEditions.Find(edition.Id)!.RegistrationStatus);
    }

    // ─── Public photo galleries (#548) ───

    private async Task<(Event ev, EventEdition edition)> SeedEditionWithGalleries(string slug)
    {
        var ev = CreateTestEvent($"Gallery Event {slug}");
        ev.Slug = slug;
        var edition = CreateTestEdition(ev.Id);
        // GetEventsQuery only surfaces galleries via the "relevant" edition, which requires a
        // future (or ongoing/recent) date — push it forward so all three handlers under test
        // treat this edition consistently, regardless of when the suite actually runs.
        var futureDate = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(30));
        edition.Date = futureDate;
        edition.Year = futureDate.Year;
        var photographer = new Photographer { Id = Guid.NewGuid(), Name = "Jón Jónsson", Slug = $"jon-jonsson-{Guid.NewGuid():N}" };
        var galleries = new[]
        {
            new PhotoGallery { Id = Guid.NewGuid(), EventEditionId = edition.Id, Url = "https://photos.example.com/third", SortOrder = 2, CreatedBy = "admin@utanvega.is" },
            new PhotoGallery { Id = Guid.NewGuid(), EventEditionId = edition.Id, Url = "https://photos.example.com/first", SortOrder = 0, PhotographerId = photographer.Id, Title = "Race day", TitleEn = "Race day", CreatedBy = "admin@utanvega.is" },
            new PhotoGallery { Id = Guid.NewGuid(), EventEditionId = edition.Id, Url = "https://photos.example.com/second", SortOrder = 1, CreatedBy = "admin@utanvega.is" },
        };

        using var ctx = _factory.CreateContext();
        ctx.Events.Add(ev);
        ctx.EventEditions.Add(edition);
        ctx.Photographers.Add(photographer);
        ctx.PhotoGalleries.AddRange(galleries);
        await ctx.SaveChangesAsync();
        return (ev, edition);
    }

    [Fact]
    public async Task GetEvent_BySlug_Editions_CarryGalleries_OrderedBySortOrder()
    {
        await SeedEditionWithGalleries("gallery-detail-event");

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("gallery-detail-event"), CancellationToken.None);

        var editionDto = Assert.Single(result!.Editions);
        Assert.Equal(
            new[] { "https://photos.example.com/first", "https://photos.example.com/second", "https://photos.example.com/third" },
            editionDto.Galleries.Select(g => g.Url).ToArray());
        Assert.Equal("Jón Jónsson", editionDto.Galleries[0].PhotographerName);
    }

    [Fact]
    public async Task GetEvent_BySlug_EditionWithoutGalleries_ReturnsEmptyList_NeverNull()
    {
        var ev = CreateTestEvent("No Gallery Event");
        ev.Slug = "no-gallery-event";
        var edition = CreateTestEdition(ev.Id);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("no-gallery-event"), CancellationToken.None);

        var editionDto = Assert.Single(result!.Editions);
        Assert.NotNull(editionDto.Galleries);
        Assert.Empty(editionDto.Galleries);
    }

    [Fact]
    public async Task GetAllEventDetails_Editions_CarryGalleries_OrderedBySortOrder()
    {
        await SeedEditionWithGalleries("gallery-admin-detail-event");

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var eventDetail = Assert.Single(result, e => e.Slug == "gallery-admin-detail-event");
        var editionDto = Assert.Single(eventDetail.Editions);
        Assert.Equal(
            new[] { "https://photos.example.com/first", "https://photos.example.com/second", "https://photos.example.com/third" },
            editionDto.Galleries.Select(g => g.Url).ToArray());
    }

    [Fact]
    public async Task GetEvents_Summary_IncludesGalleries_FromRelevantEdition()
    {
        await SeedEditionWithGalleries("gallery-summary-event");

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var summary = Assert.Single(result, e => e.Slug == "gallery-summary-event");
        Assert.NotNull(summary.Galleries);
        Assert.Equal(3, summary.Galleries!.Count);
        Assert.Equal("https://photos.example.com/first", summary.Galleries[0].Url);
    }

    [Fact]
    public async Task GetEvents_Summary_EventWithoutGalleries_ReturnsEmptyList_NeverNull()
    {
        var ev = CreateTestEvent("No Gallery Summary Event");
        ev.Slug = "no-gallery-summary-event";
        var edition = CreateTestEdition(ev.Id);
        edition.Date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(10);
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            ctx.EventEditions.Add(edition);
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var summary = Assert.Single(result, e => e.Slug == "no-gallery-summary-event");
        Assert.NotNull(summary.Galleries);
        Assert.Empty(summary.Galleries!);
    }

    // ─── EventTags (#1949) ───

    [Fact]
    public async Task Create_Event_WithTagIds_CreatesOneEventTagPerTag()
    {
        Guid tagA, tagB;
        using (var ctx = _factory.CreateContext())
        {
            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagA, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Tag A", Color: null), CancellationToken.None);
            (tagB, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Tag B", Color: null), CancellationToken.None);
        }

        using var ctx2 = _factory.CreateContext();
        var handler = new CreateEventCommandHandler(ctx2, _cacheInvalidator);
        var (id, _) = await handler.Handle(new CreateEventCommand(
            Name: "Tagged Event",
            Slug: "tagged-event-create",
            Description: null,
            Type: "Race",
            ActivityType: "TrailRunning",
            Status: "Active",
            OrganizerName: null,
            OrganizerWebsite: null,
            OrganizerId: null,
            AlertMessage: null,
            AlertSeverity: null,
            LocationId: null,
            ScheduleRule: null,
            SocialLinks: null,
            TagIds: new List<Guid> { tagA, tagB }
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var eventTags = verifyCtx.EventTags.Where(et => et.EventId == id).ToList();
        Assert.Equal(2, eventTags.Count);
        Assert.Contains(eventTags, et => et.TagId == tagA);
        Assert.Contains(eventTags, et => et.TagId == tagB);
    }

    [Fact]
    public async Task Create_Event_WithDuplicateTagId_CreatesOneEventTagPerDistinctTag()
    {
        Guid tagA, tagB;
        using (var ctx = _factory.CreateContext())
        {
            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagA, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Tag C", Color: null), CancellationToken.None);
            (tagB, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Tag D", Color: null), CancellationToken.None);
        }

        using var ctx2 = _factory.CreateContext();
        var handler = new CreateEventCommandHandler(ctx2, _cacheInvalidator);
        var (id, _) = await handler.Handle(new CreateEventCommand(
            Name: "Duplicate Tagged Event",
            Slug: "duplicate-tagged-event-create",
            Description: null,
            Type: "Race",
            ActivityType: "TrailRunning",
            Status: "Active",
            OrganizerName: null,
            OrganizerWebsite: null,
            OrganizerId: null,
            AlertMessage: null,
            AlertSeverity: null,
            LocationId: null,
            ScheduleRule: null,
            SocialLinks: null,
            TagIds: new List<Guid> { tagA, tagB, tagA }
        ), CancellationToken.None);

        using var verifyCtx = _factory.CreateContext();
        var eventTags = verifyCtx.EventTags.Where(et => et.EventId == id).ToList();
        Assert.Equal(2, eventTags.Count);
        Assert.Contains(eventTags, et => et.TagId == tagA);
        Assert.Contains(eventTags, et => et.TagId == tagB);
    }

    [Fact]
    public async Task Update_Event_WithTagIds_OnEventWithNoTags_CreatesExactlyRequestedEventTags()
    {
        var ev = CreateTestEvent("Untagged Event");
        Guid tagA, tagB;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagA, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Update Tag A", Color: null), CancellationToken.None);
            (tagB, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Update Tag B", Color: null), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEventCommand(ev, tagIds: new List<Guid> { tagA, tagB }), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        var eventTags = verifyCtx.EventTags.Where(et => et.EventId == ev.Id).ToList();
        Assert.Equal(2, eventTags.Count);
        Assert.Contains(eventTags, et => et.TagId == tagA);
        Assert.Contains(eventTags, et => et.TagId == tagB);
    }

    [Fact]
    public async Task Update_Event_WithTagIds_AddRemoveDiff_LeavesSharedTagRowUntouched()
    {
        // Acceptance: [tagA,tagB] -> [tagB,tagC] removes tagA, adds tagC, and leaves tagB's
        // EventTag row untouched (not deleted+recreated) — asserted via the row's own Id staying
        // the same across the update.
        var ev = CreateTestEvent("Retagged Event");
        Guid tagA, tagB, tagC;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagA, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Diff Tag A", Color: null), CancellationToken.None);
            (tagB, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Diff Tag B", Color: null), CancellationToken.None);
            (tagC, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Diff Tag C", Color: null), CancellationToken.None);
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEventCommand(ev, tagIds: new List<Guid> { tagA, tagB }), CancellationToken.None);
        }

        Guid tagBRowId;
        using (var ctx = _factory.CreateContext())
        {
            tagBRowId = ctx.EventTags.Single(et => et.EventId == ev.Id && et.TagId == tagB).Id;
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            await handler.Handle(BuildUpdateEventCommand(ev, tagIds: new List<Guid> { tagB, tagC }), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        var eventTags = verifyCtx.EventTags.Where(et => et.EventId == ev.Id).ToList();
        Assert.Equal(2, eventTags.Count);
        Assert.DoesNotContain(eventTags, et => et.TagId == tagA);
        Assert.Contains(eventTags, et => et.TagId == tagC);
        // tagB's row survives with the same Id — proves it was left alone, not removed and re-added.
        var tagBRow = Assert.Single(eventTags, et => et.TagId == tagB);
        Assert.Equal(tagBRowId, tagBRow.Id);
    }

    [Fact]
    public async Task Update_Event_WithNullTagIds_LeavesExistingEventTagsUntouched()
    {
        var ev = CreateTestEvent("Null TagIds Event");
        Guid tagId;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagId, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Untouched Tag", Color: null), CancellationToken.None);

            ctx.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            await ctx.SaveChangesAsync();
        }

        using (var ctx = _factory.CreateContext())
        {
            var handler = new UpdateEventCommandHandler(ctx, _cacheInvalidator);
            // TagIds omitted (null) — existing EventTag rows must be left exactly as they are.
            await handler.Handle(BuildUpdateEventCommand(ev, tagIds: null), CancellationToken.None);
        }

        using var verifyCtx = _factory.CreateContext();
        var eventTags = verifyCtx.EventTags.Where(et => et.EventId == ev.Id).ToList();
        var tag = Assert.Single(eventTags);
        Assert.Equal(tagId, tag.TagId);
    }

    // Shared helper for the TagIds sync tests above — fills in every other UpdateEventCommand
    // field with the source event's own current values, isolating TagIds as the only thing
    // meaningfully varying between calls (same spirit as CreateTestEvent/CreateTestEdition).
    private static UpdateEventCommand BuildUpdateEventCommand(Event ev, List<Guid>? tagIds) =>
        new(
            Id: ev.Id,
            Name: ev.Name,
            Slug: ev.Slug,
            Description: ev.Description,
            Type: ev.Type.ToString(),
            ActivityType: ev.ActivityType.ToString(),
            Status: ev.Status.ToString(),
            OrganizerName: ev.OrganizerName,
            OrganizerWebsite: ev.OrganizerWebsite,
            OrganizerId: ev.OrganizerId,
            AlertMessage: ev.AlertMessage,
            AlertSeverity: ev.AlertSeverity,
            LocationId: ev.LocationId,
            ScheduleRule: null,
            SocialLinks: null,
            GpxPointLat: null,
            GpxPointLng: null,
            TagIds: tagIds
        );

    [Fact]
    public async Task GetEvents_Summary_IncludesTags()
    {
        var ev = CreateTestEvent("Tags Summary Event");
        ev.Slug = "tags-summary-event";
        Guid tagId;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagId, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Summary Tag", NameEn: "Summary Tag En", Color: "#123456"), CancellationToken.None);
            ctx.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventsQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventsQuery(), CancellationToken.None);

        var summary = Assert.Single(result, e => e.Slug == "tags-summary-event");
        Assert.NotNull(summary.Tags);
        var tag = Assert.Single(summary.Tags!);
        Assert.Equal("Summary Tag", tag.Name);
        Assert.Equal("Summary Tag En", tag.NameEn);
        Assert.Equal("#123456", tag.Color);
    }

    [Fact]
    public async Task GetEvent_BySlug_IncludesTags()
    {
        var ev = CreateTestEvent("Tags Detail Event");
        ev.Slug = "tags-detail-event";
        Guid tagId;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagId, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Detail Tag", NameEn: "Detail Tag En", Color: "#abcdef"), CancellationToken.None);
            ctx.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetEventQuery("tags-detail-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.NotNull(result!.Tags);
        var tag = Assert.Single(result.Tags!);
        Assert.Equal("Detail Tag", tag.Name);
        Assert.Equal("Detail Tag En", tag.NameEn);
        Assert.Equal("#abcdef", tag.Color);
    }

    [Fact]
    public async Task GetPublicEvent_BySlug_IncludesTags()
    {
        var ev = CreateTestEvent("Tags Public Detail Event");
        ev.Slug = "tags-public-detail-event";
        Guid tagId;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagId, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Public Detail Tag", NameEn: "Public Detail Tag En", Color: "#fedcba"), CancellationToken.None);
            ctx.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetPublicEventQueryHandler(queryCtx, _scheduleEngine);
        var result = await handler.Handle(new GetPublicEventQuery("tags-public-detail-event"), CancellationToken.None);

        Assert.NotNull(result);
        Assert.NotNull(result!.Tags);
        var tag = Assert.Single(result.Tags!);
        Assert.Equal("Public Detail Tag", tag.Name);
        Assert.Equal("Public Detail Tag En", tag.NameEn);
        Assert.Equal("#fedcba", tag.Color);
    }

    [Fact]
    public async Task GetAllEventDetails_IncludesTags()
    {
        var ev = CreateTestEvent("Tags Admin Detail Event");
        ev.Slug = "tags-admin-detail-event";
        Guid tagId;
        using (var ctx = _factory.CreateContext())
        {
            ctx.Events.Add(ev);
            await ctx.SaveChangesAsync();

            var tagHandler = new Utanvega.Backend.Application.Tags.CreateTagCommandHandler(ctx);
            (tagId, _) = await tagHandler.Handle(new Utanvega.Backend.Application.Tags.CreateTagCommand(Name: "Admin Detail Tag", NameEn: "Admin Detail Tag En", Color: "#112233"), CancellationToken.None);
            ctx.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            await ctx.SaveChangesAsync();
        }

        using var queryCtx = _factory.CreateContext();
        var handler = new GetAllEventDetailsQueryHandler(queryCtx);
        var result = await handler.Handle(new GetAllEventDetailsQuery(), CancellationToken.None);

        var eventDetail = Assert.Single(result, e => e.Slug == "tags-admin-detail-event");
        Assert.NotNull(eventDetail.Tags);
        var tag = Assert.Single(eventDetail.Tags!);
        Assert.Equal("Admin Detail Tag", tag.Name);
        Assert.Equal("Admin Detail Tag En", tag.NameEn);
        Assert.Equal("#112233", tag.Color);
    }
}
