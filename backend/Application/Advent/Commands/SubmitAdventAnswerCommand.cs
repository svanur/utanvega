using MediatR;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Utanvega.Backend.Core.Entities;
using Utanvega.Backend.Infrastructure.Newsletter;
using Utanvega.Backend.Infrastructure.Persistence;

namespace Utanvega.Backend.Application.Advent.Commands;

/// <summary>Why a <see cref="SubmitAdventAnswerCommand"/> did or didn't win a ticket.</summary>
public enum SubmitAdventAnswerOutcome
{
    /// <summary>The day is outside 1-24 or not yet unlocked — rejected before checking the answer.</summary>
    DayLocked,

    /// <summary><paramref name="SelectedIndex"/> didn't match. No row written, MailerLite not called.</summary>
    Incorrect,

    /// <summary>
    /// Correct — either a brand-new ticket was written this call, or the caller already held one
    /// for this day (idempotent repeat win). MailerLite is only called on the former.
    /// </summary>
    Correct,
}

/// <summary>
/// The handler's full result — <see cref="CorrectIndex"/> is populated only alongside
/// <see cref="SubmitAdventAnswerOutcome.Correct"/> (#1960: the already-won dialog reveals which
/// choice was right). <see cref="SubmitAdventAnswerOutcome.Incorrect"/> and
/// <see cref="SubmitAdventAnswerOutcome.DayLocked"/> keep <c>null</c> — the correct index must
/// never leak alongside a wrong guess, which is still live and retryable.
/// </summary>
public sealed record SubmitAdventAnswerResult(SubmitAdventAnswerOutcome Outcome, int? CorrectIndex = null);

public sealed record SubmitAdventAnswerCommand(int Day, int SelectedIndex, string Email)
    : IRequest<SubmitAdventAnswerResult>;

/// <summary>
/// Validates the day is unlocked and computes correctness server-side — the correct index only
/// reaches the caller on the <see cref="SubmitAdventAnswerOutcome.Correct"/> outcome (#1960), never
/// alongside <see cref="SubmitAdventAnswerOutcome.Incorrect"/>, so a wrong guess still can't be used
/// to brute-force the answer. A correct answer is a mandatory-signup event: it upserts
/// an <see cref="AdventEntry"/> (idempotent — a repeat win is a no-op, not an error) and calls
/// <see cref="MailerLiteClientProvider.SubscribeAsync"/> only on the call that actually wrote the
/// row — a repeat win for an already-held ticket is a no-op end to end, so it doesn't re-trigger
/// MailerLite's confirmation email on every re-submission of the same correct answer (#1880).
/// A MailerLite failure is logged, never thrown — it must not fail the ticket (#1875 AC).
/// </summary>
public sealed class SubmitAdventAnswerCommandHandler(
    UtanvegaDbContext db,
    TimeProvider timeProvider,
    AdventTestOverride testOverride,
    MailerLiteClientProvider mailerLite,
    ILogger<SubmitAdventAnswerCommandHandler> logger
) : IRequestHandler<SubmitAdventAnswerCommand, SubmitAdventAnswerResult>
{
    public async Task<SubmitAdventAnswerResult> Handle(SubmitAdventAnswerCommand request, CancellationToken cancellationToken)
    {
        if (!AdventCalendar.IsDayUnlocked(request.Day, timeProvider, testOverride.UnlockAllDoors))
            return new SubmitAdventAnswerResult(SubmitAdventAnswerOutcome.DayLocked);

        var question = AdventQuestions.ForDay(request.Day);
        if (question is null)
            return new SubmitAdventAnswerResult(SubmitAdventAnswerOutcome.DayLocked);

        if (request.SelectedIndex != question.CorrectIndex)
            return new SubmitAdventAnswerResult(SubmitAdventAnswerOutcome.Incorrect);

        var normalizedEmail = AdventEmailNormalizer.Normalize(request.Email);

        var alreadyWon = await db.AdventEntries.AsNoTracking().AnyAsync(
            e => e.Email == normalizedEmail && e.Day == request.Day && e.Source == AdventEntrySource.Answer,
            cancellationToken);

        if (!alreadyWon)
        {
            db.AdventEntries.Add(new AdventEntry
            {
                Id = Guid.NewGuid(),
                Email = normalizedEmail,
                Day = request.Day,
                Source = AdventEntrySource.Answer,
                CreatedAt = timeProvider.GetUtcNow().UtcDateTime,
            });

            try
            {
                await db.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: "23505" })
            {
                // Concurrent duplicate submission for this email/day raced us to the unique index
                // — the row exists either way, so this is the same idempotent success as the
                // alreadyWon branch above (#1875 AC: "no second row created, no error surfaced").
            }

            // Only reached when a row was just written for the first time (fresh insert or the
            // duplicate-key-race catch above, both of which mean "a row now exists that didn't
            // before this call"). A repeat win takes the alreadyWon branch above and never reaches
            // here, so re-submitting a correct answer no longer re-fires MailerLite's confirmation
            // email on every call (#1880). The #1875 AC that a MailerLite failure doesn't fail the
            // ticket still holds — the row is already committed by the time this runs.
            try
            {
                var result = await mailerLite.SubscribeAsync(normalizedEmail, cancellationToken);
                if (result.Outcome == MailerLiteSubscribeOutcome.Failed)
                    logger.LogError("Failed to subscribe advent entrant to MailerLite: {Detail}", result.ErrorDetail);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Failed to subscribe advent entrant to MailerLite");
            }
        }

        return new SubmitAdventAnswerResult(SubmitAdventAnswerOutcome.Correct, question.CorrectIndex);
    }
}
