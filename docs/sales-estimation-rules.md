# Sales estimation rules

This is the reference for how the project turns auction feeds into hourly **sold**, **expired** and **relisted** units. Read it before changing the estimators or using their output, for example as the Horde sales cap in the [Alliance → Neutral score](alliance-neutral-score-spec.md). [ADR 18](adr/18-alliance-neutral-score.md) · [Operations](../cloudflare/live/README.md#sales-estimates)

## Biases to remember

- **Relisted units are an upper bound, and sold units are a lower bound.** The relist rule cannot see who posted a listing. Suppose a buyer takes a listing while a competitor posts the same item more cheaply in the same interval. The removal is then counted as relisted, not sold. Every ambiguous case moves units from sold to relisted, and never the other way. Treat a sale rate as conservative. Treat a relist count as "at most".
- **Expiries at or below the floor count as sold.** The fill-order rule proves only that listings above the floor went unbought. A listing in its last two hours that disappears at or below the floor may have expired, but it counts as sold. Posts of 2 hours are always in this window. This likely explains part of Small Egg's ID estimate running 60–85% above wowfah and forever-ah on Dec. 11. Those sites count only listings that vanished with at least 2 hours left. See [ambiguity tags](#ambiguity-tags).
- **Cancellations without a cheaper repost still count as sold.** A seller who cancels and does not repost, or reposts at the same or a higher price, is counted as a sale. This happened with the Nov. 30 Raw Winter Squid reset. Sold units can therefore also be too high. The two errors do not cancel predictably.
- **Activity inside one interval is invisible.** A listing posted and bought between two feeds never appears, so sold units undercount fast markets.
- **Archive estimates are coarser than ID estimates.** The archive sees price levels, not listings. It cannot tell a refilled level from an untouched one. Its "expired" column holds units removed without a sale, not confirmed expiries.

## Rules, in the order they apply

1. **Partial fill (ID classifier).** If the same commodity listing ID has a lower quantity, the decrease is sold. Item listings cannot be partly bought. A changed price, item or quantity increase is counted as an anomaly.
2. **Could not have expired.** If a listing disappears while its time-left bucket guaranteed more remaining time than elapsed, it was bought or cancelled. It goes to the relist rule. Bucket bounds are SHORT 0, MEDIUM 30 min, LONG 2 h and VERY_LONG 8 h, with a 10-minute source-time margin. Forever posts last 2, 8 or 24 hours. New posts first appear as MEDIUM, LONG or VERY_LONG. [Classifier](../cloudflare/live/sales-classifier.mjs)
3. **Could have expired.** A commodity follows the fill-order rule. An item counts as expired.
4. **Fill-order rule** ([`shared/fill-order.mjs`](../shared/fill-order.mjs), permanent; owner-confirmed). Commodity purchases fill cheapest first. The floor is the cheapest previous price that stayed fully listed. A removal at or below the floor is sold. One above it went unbought: it expired, was cancelled or was repriced.
5. **Relist rule** ([`shared/relist.mjs`](../shared/relist.mjs), permanent; owner decision of Dec. 11, 2026). It applies to units that would otherwise count as sold. Such units count as relisted when new units of the same item appear at a strictly lower price in the same interval. For equipment, the variant must also match. Matching runs from the cheapest units, and each new unit explains at most one removed unit. Unmatched units remain sold. Expiries and partial fills are never relisted.
6. **Archive estimator** ([`shared/archive-sales.mjs`](../shared/archive-sales.mjs), **temporary, retires on Mar. 10, 2027**). It compares consecutive hourly commodity ladders. A decrease below the cheapest level that did not fall is sold, subject to the relist rule. Other decreases count as removed. Equipment is skipped. For each house, archive intervals can end at or before the start of its first version 2 ID interval.

## Ambiguity tags

Since Dec. 11, 2026, each ID interval also records units that passed through a branch that cannot tell a purchase from another outcome. Intervals carry `ambiguity: 1`. Each item has a sixth field, `[soldMaybeExpiredAtFloor, soldMaybeExpiredBelowFloor, soldMaybeExpiredNoFloor, repostSuspect, expiredMaybeSold]`. Each price level adds a fifth number: sold units that may have expired, the sum of the first three tags. `/api/sales` reports these as named fields under `ambiguous`. The tags leave the recorded sold, expired and relisted counts intact. The [optional trade comparison](../README.md#comparing-prices-with-sales) excludes possible expirations from its evidence, while the default score uses the recorded sold counts. Earlier intervals without tags have unknown ambiguity.

- **`soldMaybeExpiredAtFloor`** (sold): the listing could have expired and was priced exactly at the floor. A listing at the same price stayed whole, which suggests nobody bought at that price. One example is the Searing Gourd seller who reposts 2-hour batches at 3g.
- **`soldMaybeExpiredBelowFloor`** (sold): the listing could have expired and was priced below the floor. This fits a purchase, but the cheapest listing may simply have run out.
- **`soldMaybeExpiredNoFloor`** (sold): the listing could have expired, and no listing of the item stayed whole. Examples are a whole book expiring, the item vanishing, or every listing being partly bought. This is the weakest evidence.
- **`repostSuspect`** (sold, an upper bound): the listing could not have expired, and the same item reappeared at the same or a higher price. It may be a cancel-and-repost or a reprice up. Only new units the relist rule left unmatched are used. A real sale beside an unrelated new post is also tagged.
- **`expiredMaybeSold`** (expired): equipment that could have expired. It may have been bought.

[Check-back plan](sales-estimate-checkback.md). Partial fills are never tagged. A cancellation with no repost cannot be detected. The archive estimator has no tags: every archive sale is inferred.

## Item detail

Since Dec 23, 2026, each ID interval carries `detail: 1` and records two more breakdowns. They describe the same units and leave every count above unchanged.

- **Repost suspects by price.** Each price level adds a sixth number, the `repostSuspect` units at that price. Earlier intervals have only the item total.
- **Sales by bonus list.** Items sold with bonus lists, such as random suffixes, add an eighth field: `[[bonusLists, [[unitAsk, sold, expired, relisted, repostSuspect], ...]], ...]`. `/api/sales` reports it as `bonuses`. Context and modifiers are ignored, because they mark where an item came from. Units without a bonus list appear only in the item's own levels. The relist rule still compares exact variants.

Earlier intervals cannot be split by suffix, because their estimates kept only the base item.

## Records

- **Estimate versions.** Version 1 ID intervals, from Dec. 10–11, 2026, predate the relist rule and overcount sales. Readers must treat them as superseded. The archive backfill may cover their hours.
- **Gaps.** A gap remains a gap. The sale rate is units sold divided by covered hours. The classifier never falls back to the archive, and the archive leaves gaps after the first current ID interval begins.
- **Retention.** Estimates are anonymous and kept for 90 days. Previous-feed state expires within 24 hours. The [return diagnostic](adr/20-auction-returns.md) also keeps missing IDs and quantities in private KV for up to 24 hours from last observation. [Retention decision](adr/05-blizzard-api-terms.md#owner-retention-decision-2026-12-10)
