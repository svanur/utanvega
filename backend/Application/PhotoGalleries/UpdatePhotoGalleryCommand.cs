using MediatR;
using Microsoft.EntityFrameworkCore;
using Utanvega.Backend.Application.Caching;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.PhotoGalleries;

public record UpdatePhotoGalleryCommand(
    Guid Id,
    string Url,
    Guid? PhotographerId,
    string? Title,
    string? TitleEn = null,
    int SortOrder = 0
) : IRequest<bool>;

public class UpdatePhotoGalleryCommandHandler : IRequestHandler<UpdatePhotoGalleryCommand, bool>
{
    private readonly UtanvegaDbContext _context;
    private readonly ICacheInvalidator _cacheInvalidator;
    private readonly IPhotoGalleryUrlRehostService _rehostService;

    public UpdatePhotoGalleryCommandHandler(
        UtanvegaDbContext context, ICacheInvalidator cacheInvalidator, IPhotoGalleryUrlRehostService rehostService)
    {
        _context = context;
        _cacheInvalidator = cacheInvalidator;
        _rehostService = rehostService;
    }

    public async Task<bool> Handle(UpdatePhotoGalleryCommand request, CancellationToken cancellationToken)
    {
        var gallery = await _context.PhotoGalleries
            .Include(g => g.EventEdition)
            .ThenInclude(ed => ed.Event)
            .FirstOrDefaultAsync(g => g.Id == request.Id, cancellationToken);
        if (gallery is null) return false;

        // #2070: only re-host when the Url actually changed — re-submitting the same (possibly
        // already-our-own-storage) Url on every unrelated field edit would otherwise re-fetch and
        // re-upload it needlessly on every save.
        gallery.Url = string.Equals(request.Url, gallery.Url, StringComparison.Ordinal)
            ? gallery.Url
            : await _rehostService.RehostAsync(request.Url, gallery.Id, cancellationToken);
        gallery.PhotographerId = request.PhotographerId;
        gallery.Title = request.Title;
        gallery.TitleEn = request.TitleEn;
        gallery.SortOrder = request.SortOrder;

        await _context.SaveChangesAsync(cancellationToken);
        _cacheInvalidator.InvalidateEvent(gallery.EventEdition.Event.Slug);
        return true;
    }
}
