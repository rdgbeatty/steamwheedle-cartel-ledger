# Alliance → Neutral trade score spec

**Status.** Agreed with the owner on Dec. 10, 2026 and implemented on Dec. 11, 2026. It replaces **Profit × volume** and its listed-stock volume filters. [ADR 18](adr/18-alliance-neutral-score.md) · [README section](../README.md#alliance--neutral-opportunities) · [Score calculation](../shared/trade-score.mjs) · [Trade screening decision](adr/04-alliance-neutral-strategy.md)

This spec records the original implementation. For current classifier behavior, including relist matching and ambiguity tags, use the [sales estimation rules](sales-estimation-rules.md). Vendor metadata now also comes from the [Forever game client](adr/19-game-client-items.md) where the API catalog has gaps. The [supported-price comparison](adr/21-supported-trade-comparison.md) is a separate, opt-in view.

## Goal

Rank each opportunity by the gold the owner would make from **one 8-hour Blackwater post**. Price the post so the owner and the Horde-side trader make the same gold per unit. Size the batch by what Alliance can supply and what Horde can absorb. Then subtract the cost of failed posts and an adverse price move at the owner's chosen tolerance. The score remains in gold, not points.

## Owner decisions (2026-12-10)

- **Equal split by default.** The neutral list price gives both traders the same profit per unit. A slider can move the share.
- **8-hour Blackwater posts.** After a miss, the owner loses the deposit and sells the units on Alliance, where prices have usually fallen and converged. Exclude 24-hour posts.
- **Gold is not the constraint.** Rank by absolute gold. Don't rank by return on capital or size batches by a loss limit.
- **Batch size** is the smaller of the profitable Alliance stock and **8 hours of estimated Horde sales**. Neutral sales do not size the batch, because trading into inactive markets is part of the strategy.
- **Misses slider** from 0 to 5, shown with the trade's miss cushion.
- **Horde price** uses a quantity percentile of the Horde book, not a fixed unit depth, so it works for both thin and liquid items.
- **Spike rules** (owner decision, Dec. 11, 2026). A dropdown selects *usual price + sales at price* (default), *usual price only*, *sales at price only* or *none*.
  - *Usual price:* H becomes the lower of the current 5% ask and the usual price, the median of the last 14 complete days' median hourly Horde minimum buyout.
  - *Sales at price:* the batch cap counts only Horde units sold at or above the Horde trader's break-even, N / 0.95.
  - The usual price is shown beside the Horde ask whenever the usual-price rule is off.
  - A **SPIKE?** badge marks rows whose ask is above 1.5× the usual price, or where no Horde sale in 7 days reached the break-even for a post at the Alliance minimum.
  - Per-item typical price moves in place of the fixed price drop are deferred.
- **Sales estimation** uses an auction-ID classifier for new hours and an archive estimator only for earlier hours. Keep the archive estimator separate so it can be deleted within 90 days of the classifier's start.
- **Retention.** Retain hourly sales estimates for 90 days, like the market books. Keep auction IDs and time-left values only until the next feed has been compared, for 24 hours at most. They must never remain in any copy for more than 30 days. [Retention decision](adr/05-blizzard-api-terms.md#owner-retention-decision-2026-12-10)
- **Unknown vendor value.** Show "Deposit unknown". The row stays visible at zero misses and is hidden when the misses slider is above zero. The owner will review the gap once the site is live.
- **Relists (2026-12-11).** A listing that could not have expired and disappears while new listings of the same item appear at a lower price counts as relisted, not sold. Track relisted units per hour in both estimators. [ADR 18](adr/18-alliance-neutral-score.md)
- **Neutral route activity** is a separate follow-up. [Neutral route activity](neutral-route-activity.md)

## Score

| Constant | Value | Basis |
|---|---|---|
| Neutral cut | 15% | Existing constant, community-measured |
| Faction cut | 5% | Existing constant, community-measured |
| Blackwater 8-hour deposit | 100% of vendor value per unit | Community measurement gives 25%, 100% and 300% for 2, 8 and 24 hours. It is not confirmed by Blizzard. [wowfah measurements](https://wowfah.com/guides/wow-forever-auction-house-cut-and-deposit) |
| Horde price percentile | 5%, weighted by units | The cheapest 5% of listed Horde buyout units are priced below it, and 95% are priced at or above it |
| Horde cap | 8 hours of estimated Horde sales | Owner decision |
| Sales lookback | 7 days | AI decision |

The controls above the table are **Your share** *r*, the **Misses** count *k* and **Price drop** *x*.

- *r*: 0–100%, default 50%. This means equal gold per unit for both traders.
- *k*: an integer 0–5. Its default of 1 is an AI decision.
- *x*: 0–50%, default 10%. Zero turns off the price-move stress. Its default is also an AI decision.

Each row uses:

- *H*, the Horde 5th-percentile unit ask
- *V*, the vendor sell price per unit
- *s*, estimated Horde units sold per hour over the lookback
- the Alliance buyout ladder in ascending price order

Suppose the owner buys a batch of *Q* units from the cheapest Alliance levels at average cost *Ā*:

```text
N     = (0.95·r·H + (1 − r)·Ā) / (0.85 + 0.15·r)   neutral list price (r = 50% gives (0.95·H + Ā) / 1.85)
π     = 0.85·N − Ā                                 owner profit per unit when the post sells
τ     = 0.95·H − N                                 Horde trader profit per unit (equals π at r = 50%)
D     = 1.00·V                                     8-hour Blackwater deposit per unit
M     = D + 0.05·Ā                                 one miss: lost deposit plus the Alliance cut when selling back near cost
u     = π − k·M − 0.85·x·N                         stressed profit per unit
Score = Q·u                                        gold from one 8-hour post
```

**Batch.** Cap *Q* at `8·s`. Within an Alliance price level, the score is linear in *Q*. Each unit added at Alliance price *a* changes the score by:

```text
g(a) = [r·(0.8075·H − a) − 0.85·x·(0.95·r·H + (1 − r)·a)] / (0.85 + 0.15·r) − k·(D + 0.05·a)
```

*g* decreases as *a* rises. The best batch therefore takes every Alliance unit with `g(a) > 0`, cheapest first, until it reaches the cap. A partial level is allowed. A unit priced at or above `0.8075·H` can never add to the score, so the snapshot only needs Alliance levels below that price. A row qualifies when its score is positive and it passes the remaining filters.

**Margin and price risk.** The price-drop stress lets margin raise the ranking. Compare two trades with the same `Q·π`: the one with the higher margin sells less gold at neutral, so the same percentage drop costs it less.

## Table and controls

- **Score cell:** the gold score in bold. The header shows the settings, for example *Profit after 1 miss · 10% drop*. Below the score, up to five pips show the **miss cushion** `π / M`. Show **5+** above five and **0** below one. Show no pips when the deposit is unknown.
- **Misses slider:** small bars beside each position show how many rows from the loaded snapshot would qualify at that setting.
- **Columns:** Item, Score, Batch (units and Alliance cost), List at (*N*), Profit per unit (owner *π* and trader *τ*), Margin (`π / N`), Alliance price and stock, Horde 5th-percentile price and stock, Horde sales per 8 hours with its estimate method, and the neutral minimum ask, which shows competition.
- **ⓘ dialog:** the Alliance levels in the batch, the derivation of *N*, both traders' profits, *D* and its source, *M*, *k*, *x*, the cap, the sales method and its hour coverage.
- **Filters:**
  - Keep category, search, Alliance cheaper, minimum profit per unit and profitable observations.
  - Replace **minimum profit × volume** with **minimum score** (default 1g).
  - Remove the listed-stock **Filter low volume** checkbox and its both/either setting.
  - The price-basis selector does not affect this score; hide it on this tab or label it.
  - The profitable-observations filter remains available alongside the spike rules.
- **Rows without a score:**
  - *Deposit unknown*: follow the owner decision above.
  - *Sales unknown*: there is no estimate in the lookback, which includes equipment before ID data exists. List these after the scored rows with the reason.
  - *Zero estimated Horde sales*: the cap is 0. Exclude the row and count it in the summary line.

## Data

### Vendor value

Add `sellPrice`, in copper per unit, to catalog metadata from Forever item search results. Before building, confirm with one live search request that results contain `sell_price`. If they don't, stop and ask the owner. Per-item lookups would cost thousands of requests from the shared budget. Items without metadata get `null`.

### Snapshot

- Compute `p5Buyout` for every house quote in `quoteFor`, alongside the median.
- Add Alliance `priceLevels`, truncated below `0.8075 × Horde p5Buyout` for the item. Neutral quotes already include price levels.
- Per item, add the Horde sale rate, covered hours and method mix: ID, archive or both.
- Keep Pages and the Worker compatible during deployment, as in the spread-prefix rollout.

### Sales estimate store

For each house, source hour and base item, record:

- estimated units sold, with an `id` or `archive` method tag and the hours covered
- for ID estimates, sold and expired units by unit price

The price ladders let [neutral route activity](neutral-route-activity.md) and later demand-at-price features use data collected from the first day. Expire records under the market books' 90-day source-hour rule.

Gaps remain gaps. The sale rate is units sold divided by covered hours. Hours covered by the classifier never receive archive estimates, and the classifier never falls back to the archive estimator.

### ID classifier (permanent)

On ingest, compare each house's new feeds with the previous feed's IDs, base items, variants, quantities, unit prices and time-left buckets.

- **Same ID with a lower commodity quantity:** count the decrease as sold. Cancellation removes the whole listing.
- **Missing ID that could not have expired:** if its bucket guarantees more remaining time than elapsed between the two feeds' source times, count it as sold. Cancellations are a known overcount.
- **Missing ID that could have expired:**
  - For commodities, apply the fill-order rule. If a cheaper listing of the same item from the previous feed remains with an unchanged quantity, count this listing as expired. Otherwise count it as sold.
  - For other items, count it as expired.

Verify Forever's time-left ranges before relying on them. Retail uses SHORT under 30 minutes, MEDIUM 30 minutes to 2 hours, LONG 2–12 hours and VERY_LONG 12–48 hours. Confirm them by watching the first bucket of new IDs and their changes over time.

Keep the previous state only until the next feed has been processed. Make it unreadable within 24 hours, for example with an expiring KV key or a short-lived encryption key. Don't store it where SQLite point-in-time recovery can keep it longer, and never log IDs. If the previous state is missing or older than 24 hours, start again without estimating that interval.

Measure CPU, memory, KV and storage use against Workers Free limits. If the classifier doesn't fit, stop and report. [Hosting constraint](../AGENTS.md)

### Fill-order rule (permanent, shared)

The owner confirmed that commodity purchases fill cheapest first. If a listing disappears while a cheaper listing remains with an unchanged quantity, it was not bought. Put this rule in its own module. The classifier and the archive estimator both use it.

### Archive estimator (temporary)

Use it only to backfill archived hours before the classifier's first estimate. Backfill at least the 7-day lookback. Extending it to the whole archive is optional and only useful for later hour-of-day features.

For two consecutive observed books of a commodity in one house, find the cheapest previous price level whose quantity did not fall. Count the decreases at all cheaper levels as sold. Count decreases at or above that level as cancelled, expired or repriced. If no level held, every decrease counts as sold.

This method can overcount cheap expiries and cancellations. It can undercount refilled levels and listings posted and bought within the same hour. Skip equipment, and run in bounded batches without Blizzard calls.

Keep the estimator, its backfill job and the **archive** method badge together. Add a header comment stating when they will be retired. Add a README To-do entry dated **classifier start + 90 days**. The Horde cap becomes entirely ID-based after seven days of classifier coverage.

## Order of work

1. **ID classifier and estimate store.** Deploy this first. The archive code must be retired 90 days after this date.
2. **Vendor value** in the catalog.
3. **Archive backfill.**
4. **Snapshot fields.**
5. **Pages table, controls and dialog.**

For production Worker changes, follow [AGENTS.md](../AGENTS.md): commit the verified change, then ask the owner before pushing.

## Tests

- **Formulas:**
  - At `r = 50%`, `π = τ`.
  - Choosing levels by *g* gives the same result as testing every level boundary.
  - Levels at or above `0.8075·H` never add to the score.
  - Unknown deposits follow the owner decision.
  - Zero and unknown sales produce different row states.
- **Classifier,** using synthetic feeds:
  - partial fills
  - missing IDs in each bucket and at different elapsed times
  - fill-order resolution
  - a restart after a gap longer than 24 hours
  - previous state is unreadable after 24 hours
- **Archive estimator:** replay the Raw Winter Squid books from Nov. 28 and 30 in the [Shortage Watch briefing](shortage-watch-briefing.md) as a sanity check.
- **Pages UI:** cover the controls, pips, row-count bars and dialog in the existing DOM harness.
- **Live check:** compare a few items' Horde sales per day with wowfah or forever-ah by hand. Don't import either as a data source.

## Deferred

- **Typical price moves.** Per-item typical 8-hour Horde price moves could replace the fixed price drop. The owner deferred this on Dec. 11, 2026, after choosing the spike rules above.
- **Neutral route activity.** This depends on the ID classifier running on house 116. [Proposal](neutral-route-activity.md)
- **2-hour and 8-hour posts compared** from ID data, as a check on the owner's choice of 8 hours.
- **Owner's own outcomes.** Import the owner's sold and expired posts to calibrate the estimates.
