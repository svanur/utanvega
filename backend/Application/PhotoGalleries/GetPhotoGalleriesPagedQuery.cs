using MediatR;
using Microsoft.EntityFrameworkCore;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.PhotoGalleries;

/// <summary>
/// Admin-only, edition-agnostic listing of every PhotoGallery row — backs the Social Media
/// background picker (#1990), which needs a library to choose from across all editions rather
/// than the per-edition scope <see cref="GetPhotoGalleriesByEditionQuery"/> provides.
/// </summary>
public record GetPhotoGalleriesPagedQuery(int Page, int PageSize) : IRequest<GetPhotoGalleriesPagedResult>;

public record GetPhotoGalleriesPagedResult(List<PhotoGalleryDto> Items, int Total);

public class GetPhotoGalleriesPagedQueryHandler : IRequestHandler<GetPhotoGalleriesPagedQuery, GetPhotoGalleriesPagedResult>
{
    private readonly UtanvegaDbContext _context;

    public GetPhotoGalleriesPagedQueryHandler(UtanvegaDbContext context)
    {
        _context = context;
    }

    public async Task<GetPhotoGalleriesPagedResult> Handle(GetPhotoGalleriesPagedQuery request, CancellationToken cancellationToken)
    {
        // Caller-supplied page/pageSize are unbounded over the wire (#1889) — clamp here so a
        // pathological pageSize can't force an unbounded Skip/Take against the DB.
        var page = Math.Max(1, request.Page);
        var pageSize = Math.Clamp(request.PageSize, 1, 100);

        var q = _context.PhotoGalleries.AsNoTracking();

        var total = await q.CountAsync(cancellationToken);

        // Id as secondary sort key (#2052) — CreatedAt alone ties when rows are seeded/created
        // in the same tick, which left relative order undefined across Skip/Take pages,
        // so a row could appear on two pages or be skipped. Id is unique, giving a stable order.
        var items = await q
            .OrderByDescending(g => g.CreatedAt)
            .ThenByDescending(g => g.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(g => new PhotoGalleryDto(
                g.Id,
                g.EventEditionId,
                g.Url,
                g.PhotographerId,
                g.Photographer == null ? null : g.Photographer.Name,
                g.Title,
                g.TitleEn,
                g.SortOrder,
                g.CreatedAt,
                g.CreatedBy
            ))
            .ToListAsync(cancellationToken);

        return new GetPhotoGalleriesPagedResult(items, total);
    }
}
