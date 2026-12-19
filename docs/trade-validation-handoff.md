# Trade validation handoff · Dec 12, 2026

**[Dec 19 review](trade-validation-review.md).** The first multi-day replay is complete for a sample. Broader testing needs cheaper historical sales reads.

## Original brief

**Start here.** The comparison is live and optional on both routes. The next decision is whether the evidence justifies changing any default rankings or sales rules. Read the [sales estimation rules](sales-estimation-rules.md) before using counts. [ADR 21](adr/21-supported-trade-comparison.md) records the owner's direction. Keep the original defaults and classifier intact pending owner approval. The [Neutral → Alliance resale sliders](adr/22-neutral-resale-sliders.md) shipped in `065d9e3` and apply to the optional comparison too.

## What to check and when

All times are UTC. Use source timestamps and actual coverage. The dates below are review targets.

| Earliest useful window | Check | Decision it informs |
|---|---|---|
| Next changed feed, then several more | Check scheduled publication health and whether the returning-ID diagnostic compares earlier batches. Include a UTC day rollover. | Can the collector sustain both features? |
| Eight subsequent observed hours after source hour 499198 | Replay both rankings at that hour and evaluate hours 499199–499206. Repeat across several days and price regimes before recommending defaults. | Do supported exit prices and batch sizes hold up? |
| Dec 14 | Review 48–72 hours of tagged intervals from Dec 11 19:00. Follow the [expiry and repost checklist](sales-estimate-checkback.md), including Small Egg and Searing Gourd. | Which removals should contribute to demand? |
| Around Dec 14 22:30 or later | After 24 hours of return tracking and another 24 hours of observations, compare return delays across houses. Use scheduled logs for expired batches. | How much do delayed reappearances matter? |
| After Dec 17 | Repeat Small Egg and Runecloth with seven days of version 2 ID estimates. Verify actual coverage and archive contribution. A full week of ambiguity tags starts later, no earlier than Dec 18 19:00. | How much did mixed archive and ID coverage affect the original score? |

## Last verified state

Commit `459a4a7` is on main. Pages assets matched the commit. Worker `422912dd-0616-4ed6-8f1c-fb0aeb38943d` published the first comparison snapshot at generation time 23:21:57 on Dec 12. All three houses had 16 fresh observations ending in hour 499198. The original Horde seven-day input still mixed 44 ID and 120 archive intervals. The comparison uses tagged ID intervals only.

| Route | Commodity candidates | Positive batches | High demand / low competition |
|---|---:|---:|---:|
| Neutral → Alliance | 134 | 76 | 7 |
| Alliance → Neutral | 372 | 56 | 2 |

These counts came from scoring all eligible snapshot rows before UI filters. Searing Gourd showed weak demand with no repeated support. Darkclaw Lobster retained a 1,359-unit batch. This verifies the calculation on a live snapshot. We do not yet know how those trades performed afterward.

**Collector health.** The manual run used seven Blizzard requests and published 94,272 rows in 3,862,740 compressed bytes. The first support read took 32.627 seconds of elapsed time with a cold cache. Check warm and cold scheduled publications in Workers Logs for `supportRead.ok`, duration, errors, snapshot bytes and resource headroom. Verify both panels still have fresh data after a source change. A successful publication can omit optional evidence. Unchanged checks do not exercise this path. See the [runbook](../cloudflare/live/README.md#price-support-comparison). Keep Workers Free. The owner previously confirmed the plan, but the deployment token could not read subscriptions.

**Returning auctions.** This updates the [earlier diagnostic handoff](auction-return-handoff.md). At about 23:25 on Dec 12, aggregate KV metadata showed one batch per house for previous source hour 499197. Alliance recorded 50,540 missing listings, Horde 53,305 and Blackwater 6,233. All three expirations matched interval start plus 24 hours. Each checked zero prior batches, so no return rate can be inferred. Follow the linked handoff for delay bins and deduplication. Read metadata only. Never retrieve, export or log auction IDs. These counters cannot identify false sales by item.

## How to evaluate the rankings

1. Reconstruct the candidate set at each observation using the [book and sales endpoints](../cloudflare/live/README.md#sales-estimates). Use only information available then. The latest snapshot gets replaced. Keep anonymous aggregate findings and respect the project's retention limits. Use sales requests of at most 24 hours. Separate missing coverage, zero sales and untagged estimates.
2. Compare the original score with [supported pricing](../shared/price-support.mjs) using the [collector's thresholds](../cloudflare/live/price-support.mjs). Record the chosen exit, units and profit, including rejected original leaders. The [historical study](price-support-investigation.md) used 90% of the ask and a 48-hour baseline. The shipped model tests exact prices against tagged activity and uses a 14-day usual price for context. Its thresholds still need independent validation.
3. Over the next eight hours measure repeat activity at or above the exit, hours the minimum held, and estimated units at that price or higher relative to the proposed batch. Compare estimates with and without possible expirations. Report sample sizes by route, supported increase, unsupported increase, ordinary weak demand and established market. Include thin and heavily supplied high-volume markets. Keep competition separate from demand.
4. Report missed profitable-looking opportunities as well as unsupported leaders. Actual fills remain unknown. Horde resale demand alone cannot show that a trader would buy the neutral listing. The current neutral activity column covers all prices. [Favorable-offer analysis](neutral-route-activity.md) remains separate work. Equipment needs variant-specific evidence before applying commodity estimates.

Bring a recommendation and examples to the owner before changing defaults, fill order, relist rules or retention. No follow-up job was scheduled.
