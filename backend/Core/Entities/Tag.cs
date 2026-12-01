namespace Utanvega.Backend.Core.Entities;

public class Tag
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Name { get; set; } = string.Empty;
    public string? NameEn { get; set; }
    public string Slug { get; set; } = string.Empty;
    public string? Color { get; set; }

    public string? TranslationHashes { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public ICollection<TrailTag> TrailTags { get; set; } = new List<TrailTag>();
    public ICollection<EventTag> EventTags { get; set; } = new List<EventTag>();
}
