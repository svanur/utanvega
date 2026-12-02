using System.Text.Json;
using FluentValidation;
using MediatR;
using Microsoft.EntityFrameworkCore;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.Events.Commands.UpdateEvent;

public record UpdateEventCommand(
    Guid Id,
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
    double? GpxPointLat,
    double? GpxPointLng,
    string? NameEn = null,
    string? DescriptionEn = null,
    string? OrganizerNameEn = null,
    string? AlertMessageEn = null,
    Dictionary<string, string>? TranslationHashes = null,
    List<Guid>? TagIds = null
) : IRequest<bool>;

public class UpdateEventCommandHandler : IRequestHandler<UpdateEventCommand, bool>
{
    private readonly UtanvegaDbContext _context;
    private readonly ICacheInvalidator _cacheInvalidator;

    public UpdateEventCommandHandler(UtanvegaDbContext context, ICacheInvalidator cacheInvalidator)
    {
        _context = context;
        _cacheInvalidator = cacheInvalidator;
    }

    public async Task<bool> Handle(UpdateEventCommand request, CancellationToken cancellationToken)
    {
        var ev = await _context.Events
            .Include(e => e.Editions)
            .ThenInclude(ed => ed.Races)
            .Include(e => e.EventTags)
            .FirstOrDefaultAsync(e => e.Id == request.Id, cancellationToken);

        if (ev == null) return false;

        Enum.TryParse<EventType>(request.Type, ignoreCase: true, out var type);
        Enum.TryParse<ActivityType>(request.ActivityType, ignoreCase: true, out var activityType);
        Enum.TryParse<EventStatus>(request.Status, ignoreCase: true, out var status);

        var oldSlug = ev.Slug;
        var oldOrganizerId = ev.OrganizerId;
        ev.Name = request.Name;
        if (!string.IsNullOrWhiteSpace(request.Slug))
            ev.Slug = request.Slug.Trim().ToLowerInvariant();
        ev.NameEn = request.NameEn;
        ev.Description = request.Description;
        ev.DescriptionEn = request.DescriptionEn;
        ev.Type = type;
        ev.ActivityType = activityType;
        if (status == EventStatus.Cancelled && ev.Status != EventStatus.Cancelled)
            // Transitioning into Cancelled always cascades to qualifying editions (and their races)
            // regardless of which path (this generic edit, the status patch, or the dedicated
            // Cancel action) triggered it — overrides the plain Status assignment below.
            ev.CancelWithEditions(DateOnly.FromDateTime(DateTime.UtcNow));
        else
            ev.Status = status;
        ev.OrganizerName = request.OrganizerName;
        ev.OrganizerNameEn = request.OrganizerNameEn;
        ev.OrganizerWebsite = request.OrganizerWebsite;
        ev.OrganizerId = request.OrganizerId;
        ev.AlertMessage = request.AlertMessage;
        ev.AlertMessageEn = request.AlertMessageEn;
        ev.AlertSeverity = request.AlertSeverity;
        ev.LocationId = request.LocationId;
        ev.ScheduleRule = request.ScheduleRule;
        ev.SocialLinks = request.SocialLinks;
        ev.GpxPointLat = request.GpxPointLat;
        ev.GpxPointLng = request.GpxPointLng;
        if (request.TranslationHashes != null)
            ev.TranslationHashes = JsonSerializer.Serialize(request.TranslationHashes);
        ev.UpdatedAt = DateTime.UtcNow;

        // Sync Tags
        if (request.TagIds != null)
        {
            var currentTags = ev.EventTags.ToList();
            var requestedTagIds = request.TagIds.ToHashSet();

            // Remove tags not in the request
            foreach (var current in currentTags)
            {
                if (!requestedTagIds.Contains(current.TagId))
                    _context.EventTags.Remove(current);
            }

            // Add new tags
            var existingTagIds = currentTags.Select(t => t.TagId).ToHashSet();
            var newTagIds = requestedTagIds.Where(id => !existingTagIds.Contains(id)).ToList();
            if (newTagIds.Count > 0)
            {
                var realTagIds = await _context.Tags.AsNoTracking()
                    .Where(t => newTagIds.Contains(t.Id))
                    .Select(t => t.Id)
                    .ToListAsync(cancellationToken);
                var missingTagIds = newTagIds.Except(realTagIds).ToList();
                if (missingTagIds.Count > 0)
                    throw new ValidationException($"Unknown TagIds: {string.Join(", ", missingTagIds)}.");
            }

            foreach (var tagId in newTagIds)
            {
                _context.EventTags.Add(new EventTag { EventId = ev.Id, TagId = tagId });
            }
        }

        await _context.SaveChangesAsync(cancellationToken);
        _cacheInvalidator.InvalidateEvent(ev.Slug);
        if (oldSlug != ev.Slug)
            _cacheInvalidator.InvalidateEvent(oldSlug);

        if (oldOrganizerId != request.OrganizerId)
        {
            var affectedOrgIds = new[] { oldOrganizerId, request.OrganizerId }
                .Where(id => id.HasValue)
                .Select(id => id!.Value)
                .Distinct()
                .ToList();

            if (affectedOrgIds.Count > 0)
            {
                var slugs = await _context.Organizers
                    .Where(o => affectedOrgIds.Contains(o.Id))
                    .Select(o => o.Slug)
                    .ToListAsync(cancellationToken);
                foreach (var orgSlug in slugs)
                    _cacheInvalidator.InvalidateOrganizer(orgSlug);
            }
        }

        return true;
    }
}
