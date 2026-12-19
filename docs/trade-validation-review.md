# Commodity trade review · Dec 19, 2026

**AI recommendation.** Keep the [comparison](../README.md#comparing-prices-with-sales) available on both routes. It helped find promising exits and reject stale asks. Check batch size separately. Keep the [owner-approved defaults](adr/21-supported-trade-comparison.md), [sales rules](sales-estimation-rules.md) and [retention limits](adr/20-auction-returns.md) unchanged.

## Next steps in order

1. **Show how much demand the batch needs.** Put units to buy, estimated eight-hour volume at the exit and the percentage required side by side. Let the trader test a smaller quantity and recalculate cost, list price and profit from the cheapest levels. Test on more items and dates before assigning a cutoff.
2. **Check the neutral buyer separately.** Start with [favorable neutral offers](neutral-route-activity.md). Show covered hours, hours with an offer and estimated take-up at favorable prices. Separate possible expirations, other removals and unknown coverage. Keep quiet routes eligible.
3. **Make a broader replay affordable.** Filter sales inside the day object before returning them to the Worker. Test bounded multi-item reads, including missing hours and untagged intervals. Verify Workers Free resource use. Repeat across more markets with the usual UI filters and retain only anonymous results.
4. **Investigate synchronized returns.** Count which returning listings were originally classified as sold, relisted or expired within the existing 24-hour deadline. Report aggregates only. Check several more days before considering corrections.

## Did the exits hold up?

Repeat means at least two of the next eight hours showed estimated sales at or above the faction exit. Volume covered means the total reached the batch size. Held means at least four hourly minimums reached the exit. Estimates exclude possible expirations unless marked raw. These market observations cannot verify a personal fill, queue position, neutral buyer or realized profit.

| Route and method | Positive batches | Repeat | Volume covered | Held | Raw repeat | Raw volume covered |
|---|---:|---:|---:|---:|---:|---:|
| Alliance → Neutral, original | 34 | 10 | 6 | 9 | 16 | 12 |
| Alliance → Neutral, comparison | 18 | 12 | 8 | 3 | 12 | 8 |
| Neutral → Alliance, original | 8 | 3 | 2 | 1 | 3 | 2 |
| Neutral → Alliance, comparison | 4 | 3 | 3 | 2 | 3 | 3 |

**Selection explains much of the difference.** On the 15 Alliance → Neutral opportunities both methods selected, each had 9 repeat and 5 volume successes. Of 19 original-only batches, just one had enough later volume. All three comparison-only batches did, all Small Egg. Searing Gourd accounted for 17 original batches. Small Egg accounted for 14 of 18 comparison batches. At the default 1g minimum, only 2 of 9 comparison batches and 1 of 21 originals had enough volume. Direct resale has too few observations for a general conclusion.

**Batch size deserves attention.** Among comparison batches headed to Neutral, 7 of 9 needing less than half the estimated Horde volume had enough subsequent volume at the exit. Only 1 of 9 needing at least half did. Within Small Egg the split was 6/7 versus 1/7. Excluding windows whose 16-hour evidence or eight-hour outcome overlapped the observed disappearance and return period (hours 499318–499339), the split was 4/5 versus 0/7. This threshold came from inspecting the sample. It needs an independent test. At the Horde trader's lower break-even price, 12/18 comparison batches had enough estimated volume.

**Keep supply separate.** Of the comparison's high-volume Horde exits, 1/3 with light nearby supply and 4/7 with nearby stock at least as large as estimated demand had repeat activity. The volume results were 0/3 and 2/7. Keep the discovery filter optional.

| Current ask assessment | Horde observations | Repeat | Held | Alliance observations | Repeat | Held |
|---|---:|---:|---:|---:|---:|---:|
| Supported increase | 6 | 5 | 3 | 1 | 0 | 0 |
| Unsupported increase | 9 | 2 | 1 | 4 | 0 | 0 |
| Established | 23 | 15 | 5 | 2 | 2 | 1 |
| Weak demand | 20 | 0 | 8 | 1 | 1 | 0 |

This table tests the current ask even when a lower exit wins or the comparison rejects the trade. A price can hold simply because the item sits there.

### Trades worth remembering

- **Searing Gourd, Dec 12 at 22 UTC.** The original 46-unit proposal scored 49.89g. The comparison rejected it. The Horde minimum held in six hours and zero estimated units traded at the exit. The screen also missed a later 0.55g opportunity on Dec 18 at 06 UTC with 60 qualifying units against 45 proposed, all in one hour.
- **Darkclaw Lobster, same Dec 12 observation.** Both used 890 copper. The comparison reduced 1,799 units and 9.19g to 1,359 units and 6.96g. The next eight hours showed 159 estimated units, 152 after exclusions, across two hours.
- **Small Egg, Dec 13 at 14 UTC.** Only the comparison found a positive batch. Its 345 units at a 997-copper Horde exit scored 1.66g. The next eight hours showed 378 qualifying units. On Dec 16 at 06 UTC the 29.02g proposal needed 5,694 units at 624 copper and saw just 91.
- **Neutral → Alliance.** At the first observation, Essence of Undeath, Crafted Solid Shot and Essence of Air showed 125.11g, 53.51g and 32.27g in the original table. The comparison rejected all three. None had qualifying activity at the ask. Across the twelve largest original resale profits, only two Alliance minimums held at the ask for four hours. Three held at the 10% lower target.

### Scope and checks

Used Blizzard data from the Ledger's [anonymous books and sales](../cloudflare/live/README.md#sales-estimates) through source hour 499357 (Dec 19 at 13 UTC). Replayed the six [check-back items](sales-estimate-checkback.md) plus Darkclaw Lobster every eight hours from 499198 to 499342. Used historical books, current catalog vendor values, the preceding 14 completed UTC days of daily median minimums, the original 168-hour input and the shipped [16-hour evidence](../cloudflare/live/price-support.mjs) and [scoring](../shared/price-support.mjs). Both routes used current default settings before UI profit filters, including one miss and a 10% drop. Tested full faction exits before stress. Direct resale uses the Alliance ask, while the original transfer uses the usual-price-capped Horde ask. Later sales played no part in selecting batches.

Required the shipped prior coverage test and eight subsequent consecutive observed hours. All houses lacked hour 499263. The next interval spanned just over two hours and failed the evidence duration test. Missing periods did not count as zero. Reconstructed unavailable pre-classifier responses with the [archive estimator](../shared/archive-sales.mjs) on known covered intervals only. All 532 overlapping item intervals matched stored price levels. All seven latest Horde rates matched the published snapshot.

The first-hour scan used the current 1,467-item commodity universe. It recovered 372 Horde spreads, 133 direct spreads before stress and 79 profitable direct candidates after stress. Historical membership can differ. For the twelve leading direct candidates we also checked later minimums. Only three had complete sales reads for the full comparison and joined the five direct observations from the regular sample. Repeated items, overlapping histories and deliberate selection limit generalization.

## Sales estimate check-back

All three houses had 167 tagged ID intervals across the latest 168 source hours. Horde covered 168.04 elapsed hours with zero archive contribution. The longer review covers all 186 tagged intervals from Dec 11 at 19 UTC through Dec 19 at 13 UTC. Percentages use estimated sold units as denominator. The first three tags are possible expirations. Repost suspects are an upper bound and can include unrelated new offers.

| Horde | Estimated sold | At floor | Below floor | No floor | Repost suspect |
|---|---:|---:|---:|---:|---:|
| Whole house | 65,659,597 | 19,910,802 (30.3%) | 9,401,717 (14.3%) | 658,848 (1.0%) | 14,662,662 (22.3%) |
| Small Egg | 195,093 | 49,157 (25.2%) | 40,936 (21.0%) | 0 | 49,060 (25.1%) |
| Searing Gourd | 3,466 | 2,122 (61.2%) | 729 (21.0%) | 355 (10.2%) | 63 (1.8%) |
| Runecloth | 607,702 | 18,473 (3.0%) | 206,396 (34.0%) | 0 | 177,443 (29.2%) |
| Thorium Ore | 156,273 | 10,446 (6.7%) | 54,642 (35.0%) | 0 | 45,506 (29.1%) |
| Icecap | 72,480 | 4,950 (6.8%) | 15,342 (21.2%) | 1,321 (1.8%) | 18,090 (25.0%) |
| Raw Winter Squid | 54,241 | 6,123 (11.3%) | 8,051 (14.8%) | 1,282 (2.4%) | 16,981 (31.3%) |

The separate expired-side tag counted 3,115,657 non-commodity units that might have sold, 7.8% of all recorded expiries. All six commodities had zero. House totals cannot isolate equipment or identify how many were purchases. Avoid inferring variant demand or reclassifying all same-price reposts.

### Outside comparison

Weekly columns are per 24 covered hours ending Dec 19 at 13 UTC. Daily columns are estimated totals over the matching wowfah window. Adjusted excludes all possible expirations. Each item links to its US PvP Horde comparison. Both trackers rely on Blizzard and neither can confirm purchases.

| Item | Week raw/day | Week adjusted/day | Matched day raw | Matched day adjusted | wowfah 24h |
|---|---:|---:|---:|---:|---:|
| [Small Egg](https://wowfah.com/us/pvp/horde/item/small-egg) | 25,522 | 14,139 | 23,920 | 8,433 | 11,148 |
| [Searing Gourd](https://wowfah.com/us/pvp/horde/item/searing-gourd) | 432 | 37 | 240 | 199 | 203 |
| [Runecloth](https://wowfah.com/us/pvp/horde/item/runecloth) | 80,538 | 51,452 | 81,385 | 41,229 | 79,945 |
| [Thorium Ore](https://wowfah.com/us/pvp/horde/item/thorium-ore) | 19,905 | 11,571 | 20,801 | 12,355 | 21,391 |
| [Icecap](https://wowfah.com/us/pvp/horde/item/icecap) | 9,291 | 6,498 | 14,714 | 10,329 | 14,489 |
| [Raw Winter Squid](https://wowfah.com/us/pvp/horde/item/raw-winter-squid) | 6,909 | 4,924 | 2,992 | 1,868 | 3,112 |

wowfah showed Dec 19 at 13:32 UTC except Searing Gourd, whose page showed Dec 16 at 09:32 UTC. That day crosses the missing hour and uses 23 intervals. [Forever AH](https://forever-ah.com/api/) returned HTTP 503 on recheck. Its earlier figures were left out. Excluding possible expirations brought Egg and Gourd closer but moved the other four further away. Keep the exclusion as an experimental sensitivity check. The [earlier mixed estimates](adr/18-alliance-neutral-score.md) covered a different market week, so changes cannot be attributed solely to the switch to IDs.

**Searing Gourd.** The first two tagged hours marked all 145 units at 29,999 copper as possible at-floor expirations. Removing those units alone at hour 499172 reduced the original score from 60.88g to 52.68g. Older untagged observations still dominated. With a full tagged week at 499357, removing at-floor units reduced 15 units and 2.78g to 7 and 1.30g. Removing all possible expirations left no batch.

**Small Egg.** At Dec 11 at 13 UTC, the original rules gave 2,550 units, a 676-copper Horde exit and 12.69g modeled profit, within the owner's reported 10–15g range. Only 11 ID and 153 archive intervals contributed. The following eight hours showed 2,693 estimated neutral units, 2,654 at 469 copper and only 39 at or above the modeled neutral price near 527 copper. The first five hours lacked ambiguity tags. Agreement on profit cannot establish the actual sale price or buyer.

## Collector and returning auctions

The [scheduled logs](../cloudflare/live/README.md#returning-auction-ids) from Dec 18 at 14:35 through Dec 19 at 14:30 UTC covered 288 successful checks, 263 unchanged and 25 publications. All 25 support reads succeeded. Median elapsed support read was 4.932 seconds, range 3.091–7.495, with 6.429 at the first UTC rollover publication. Maximum snapshot size was 3,871,063 compressed bytes against 8 MiB. The Dec 19 13:35 snapshot had 16 fresh hours per house and 52 positive comparison batches toward Neutral and 50 toward Alliance. The following 14:35 publication also succeeded. Cache temperature, peak memory and storage headroom remain unverified.

Historical reads separately produced Worker CPU errors (1102), including shorter requests. Fetch logs showed 102 CPU-limit failures during the analysis. The broader replay was stopped. Scheduled publication remained healthy. Avoid repeating the per-item sweep until reads are narrowed.

| House | Missing listings | Returns | Returning units | 1h | 2h | 3h | 4–6h | 7–12h | 13h+ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Alliance | 1,077,932 | 6,394 | 458,884 | 1,093 | 891 | 785 | 1,181 | 925 | 1,519 |
| Horde | 1,132,878 | 6,458 | 456,143 | 1,118 | 892 | 809 | 1,131 | 994 | 1,514 |
| Neutral | 118,899 | 1,006 | 66,100 | 140 | 151 | 116 | 127 | 202 | 270 |

Each house had 24 hourly batches, each checking 22 prior batches. The 66 still-live KV metadata entries matched logs and expired at interval start plus 24 hours. Counted logs once and never read ID values. All 13,858 returns appeared in the Dec 18 19:35 publication. Of those, 7,863 (56.7%) took longer than three hours. Retain the current diagnostic window. One synchronized event cannot establish a typical rate or prove which sales were false. The [diagnostic](auction-return-handoff.md) spans both feeds and all removal types.
