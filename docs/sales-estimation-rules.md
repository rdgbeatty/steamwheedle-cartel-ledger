# Sales estimation rules

This is the reference for how the project turns auction feeds into hourly **sold**, **expired** and **relisted** units. Read it before changing the estimators or using their output, for example as the Horde sales cap in the [Alliance → Neutral score](alliance-neutral-score-spec.md). [ADR 18](18-alliance-neutral-score.md) · [Operations](../cloudflare/live/README.md#sales-estimates)

## Biases to remember

- **Relisted units are an upper bound, and sold units are a lower bound.** The relist rule cannot see who posted a listing. Suppose a buyer takes a listing while a competitor posts the same item more cheaply in the same interval. The removal is then counted as relisted, not sold. Every ambiguous case moves units from sold to relisted, and never the other way. Treat a sale rate as conservative. Treat a relist count as "at most".
- **Cancellations without a cheaper repost still count as sold.** A seller who cancels and does not repost, or reposts at the same or a higher price, is counted as a sale. This happened with the Nov. 30 Raw Winter Squid reset. Sold units can therefore also be too high. The two errors do not cancel predictably.
- **Activity inside one interval is invisible.** A listing posted and bought between two feeds never appears, so sold units undercount fast markets.
- **Archive estimates are coarser than ID estimates.** The archive sees price levels, not listings. It cannot tell a refilled level from an untouched one. Its "expired" column holds units removed without a sale, not confirmed expiries.

## Rules, in the order they apply

1. **Partial fill (ID classifier).** If the same commodity listing ID has a lower quantity, the decrease is sold. Item listings cannot be partly bought. A changed price, item or quantity increase is counted as an anomaly.
2. **Could not have expired.** If a listing disappears while its time-left bucket guaranteed more remaining time than elapsed, it was bought or cancelled. It goes to the relist rule. Bucket bounds are SHORT 0, MEDIUM 30 min, LONG 2 h and VERY_LONG 8 h, with a 10-minute source-time margin. Forever posts last 2, 8 or 24 hours. New posts first appear as MEDIUM, LONG or VERY_LONG. [Classifier](../cloudflare/live/sales-classifier.mjs)
3. **Could have expired.** A commodity follows the fill-order rule. An item counts as expired.
4. **Fill-order rule** ([`shared/fill-order.mjs`](../shared/fill-order.mjs), permanent; owner-confirmed). Commodity purchases fill cheapest first. The floor is the cheapest previous price that stayed fully listed. A removal at or below the floor is sold. One above it went unbought: it expired, was cancelled or was repriced.
5. **Relist rule** ([`shared/relist.mjs`](../shared/relist.mjs), permanent; owner decision of Dec. 11, 2026). It applies to units that would otherwise count as sold. Such units count as relisted when new units of the same item appear at a strictly lower price in the same interval. For equipment, the variant must also match. Matching runs from the cheapest units, and each new unit explains at most one removed unit. Unmatched units remain sold. Expiries and partial fills are never relisted.
6. **Archive estimator** ([`shared/archive-sales.mjs`](../shared/archive-sales.mjs), **temporary, retires on Mar. 10, 2027**). It compares consecutive hourly commodity ladders. A decrease below the cheapest level that did not fall is sold, subject to the relist rule. Other decreases count as removed. Equipment is skipped. It covers only hours before the first version 2 ID interval.

## Records

- **Estimate versions.** Version 1 ID intervals, from Dec. 10–11, 2026, predate the relist rule and overcount sales. Readers must treat them as superseded. The archive backfill may cover their hours.
- **Gaps.** A gap remains a gap. The sale rate is units sold divided by covered hours. The classifier never falls back to the archive, and the archive never writes hours from the classifier's start onward.
- **Retention.** Estimates are anonymous and kept for 90 days. Auction IDs and time-left values exist only in the previous-feed state, for at most 24 hours. [Retention decision](05-blizzard-api-terms.md#owner-retention-decision-2026-12-10)
