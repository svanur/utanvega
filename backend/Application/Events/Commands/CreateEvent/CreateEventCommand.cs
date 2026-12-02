using FluentValidation;
using MediatR;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Core.Services;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.Events.Commands.CreateEvent;

public record CreateEventCommand(
    string Name,
    string? Slug,
    string? Description,
    string Type,
    string ActivityType,
    string Status,
    string? OrganizerName,
    string? OrganizerWebsite,
    Guid? OrganizerId,
    string? AlertMessage,
    string? AlertSeverity,
    Guid? LocationId,
    ScheduleRule? ScheduleRule,
    List<SocialLink>? SocialLinks,
    double? GpxPointLat = null,
    double? GpxPointLng = null,
    string? NameEn = null,
    string? DescriptionEn = null,
    string? OrganizerNameEn = null,
    string? AlertMessageEn = null,
    List<Guid>? TagIds = null
) : IRequest<(Guid Id, string Slug)>;

public class CreateEventCommandHandler : IRequestHandler<CreateEventCommand, (Guid Id, string Slug)>
{
    // Must match the unique index EF Core generates for Event.Slug (see
    // backend/Migrations/UtanvegaDbContextModelSnapshot.cs) — the default naming convention gives
    // "IX_{Table}_{Property}", i.e. IX_Events_Slug, since neither the entity config nor the
    // migration overrides it with HasDatabaseName.
    private const string SlugUniqueIndexName = "IX_Events_Slug";

    private readonly UtanvegaDbContext _context;
    private readonly ICacheInvalidator _cacheInvalidator;

    public CreateEventCommandHandler(UtanvegaDbContext context, ICacheInvalidator cacheInvalidator)
    {
        _context = context;
        _cacheInvalidator = cacheInvalidator;
    }

    public async Task<(Guid Id, string Slug)> Handle(CreateEventCommand request, CancellationToken cancellationToken)
    {
        var slug = request.Slug ?? SlugGenerator.Generate(request.Name);

        var slugExists = await _context.Events.AnyAsync(e => e.Slug == slug, cancellationToken);
        if (slugExists)
            throw new InvalidOperationException($"An event with slug '{slug}' already exists.");

        Enum.TryParse<EventType>(request.Type, ignoreCase: true, out var type);
        Enum.TryParse<ActivityType>(request.ActivityType, ignoreCase: true, out var activityType);
        Enum.TryParse<EventStatus>(request.Status, ignoreCase: true, out var status);

        var ev = new Core.Entities.Event
        {
            Name = request.Name,
            NameEn = request.NameEn,
            Slug = slug,
            Description = request.Description,
            DescriptionEn = request.DescriptionEn,
            Type = type,
            ActivityType = activityType,
            Status = status,
            OrganizerName = request.OrganizerName,
            OrganizerNameEn = request.OrganizerNameEn,
            OrganizerWebsite = request.OrganizerWebsite,
            OrganizerId = request.OrganizerId,
            AlertMessage = request.AlertMessage,
            AlertMessageEn = request.AlertMessageEn,
            AlertSeverity = request.AlertSeverity,
            LocationId = request.LocationId,
            ScheduleRule = request.ScheduleRule,
            SocialLinks = request.SocialLinks,
            GpxPointLat = request.GpxPointLat,
            GpxPointLng = request.GpxPointLng,
            CreatedAt = DateTime.UtcNow,
        };

        _context.Events.Add(ev);

        if (request.TagIds != null)
        {
            var requestedTagIds = request.TagIds.ToHashSet();

            var existingTagIds = await _context.Tags.AsNoTracking()
                .Where(t => requestedTagIds.Contains(t.Id))
                .Select(t => t.Id)
                .ToListAsync(cancellationToken);
            var missingTagIds = requestedTagIds.Except(existingTagIds).ToList();
            if (missingTagIds.Count > 0)
                throw new ValidationException($"Unknown TagIds: {string.Join(", ", missingTagIds)}.");

            foreach (var tagId in requestedTagIds)
            {
                _context.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            }
        }

        try
        {
            await _context.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException
               { SqlState: "23505", ConstraintName: SlugUniqueIndexName })
        {
            throw new InvalidOperationException($"An event with slug '{slug}' already exists.");
        }

        _cacheInvalidator.InvalidateEvent(slug);

        return (ev.Id, slug);
    }
}
