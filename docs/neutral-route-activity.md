# Neutral route activity

**Status: TODO.** The [auction-ID sales classifier](sales-estimation-rules.md) is live. The favorable-offer analysis below is still pending. On Dec. 10, 2026, the owner said these observations are important and asked for a separate record.

## Dec 19 feasibility check

In the seven days through Dec 19 at 13 UTC, [the review](trade-validation-review.md) found favorable neutral stock in 136 of 167 comparable hours for Small Egg, 40/167 for Runecloth, 23/167 for Darkclaw Lobster and 8/152 for Searing Gourd. Required both house observations and a Horde ask. Counted each hour once at the 95% threshold below. The same listing can span many hours.

**AI recommendation.** Start with hours of exposure and estimated units taken. Judge each removal against the preceding observed Horde price, when the offer was visible. Separate possible expirations, relists, other removals and gaps. A partial fill is stronger evidence than a whole listing vanishing. Existing summaries cannot reliably count distinct posts or prove an offer went ignored until expiry. Keep mixed evidence visible and leave the score unchanged.

## Why it matters

The Alliance → Neutral trade depends on a Horde-side trader buying the owner's Blackwater offer. Today, a quiet neutral book has two possible meanings: nobody is offering the trade, or offers are being made and ignored. These call for opposite actions. An unworked route is the inactive market the owner is looking for. Ignored offers suggest that no counterparty is acting, even though the spread looks good.

## Three route states

An offer is **favorable** when its neutral unit ask is at or below the Horde trader's break-even price, `0.95 × H`. Here *H* is the Horde 5th-percentile ask in the same hour. A later version may require the trader to make a minimum margin.

| State | Evidence over the recent window | Meaning |
|---|---|---|
| **Open route** | No favorable neutral offers | Nobody is running the trade. This is the target. |
| **Active route** | Favorable offers were bought, either completely or partially | A counterparty exists. Other Alliance sellers are competing for it. |
| **Ignored offers** | Favorable offers stayed listed until they expired | Warning: no Horde trader is acting. The Horde price may be thin, the item obscure or the spread illusory. |

Report the favorable, sold and expired units with each state so mixed evidence remains visible. For example, show "3 of 4 favorable posts taken in 7 days".

## Data

- The classifier already records neutral house sold and expired units by unit price for each item and hour. That data keeps its 90-day retention, and auction IDs are discarded within 24 hours. Favorable offers can therefore be evaluated later against the archived Horde price.
- **Open route** needs only price levels, so it can be computed from the existing archive before ID data accumulates.
- **Active route** and **Ignored offers** require classifier data because ladder history cannot distinguish purchases from expiries.

## Display ideas

- A badge beside the item on the Alliance → Neutral page, with counts in its tooltip.
- A filter for selected states.
- A timeline of favorable offers in the trade dialog.

Neutral activity does not affect the score or batch size, under the owner decision in the score spec.

## Open questions

- Window lengths, such as 24 hours and 7 days.
- Thresholds for assigning a state when evidence is mixed.
- Whether **Ignored offers** should demote a row or only warn.
- How to treat a favorable offer that is cancelled soon after posting.
