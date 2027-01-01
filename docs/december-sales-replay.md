# Sales rankings review · Dec 31, 2026

The sales ranking recommended fewer batches on both routes. A larger share of those batches had enough later estimated sales at the proposed exit. On Neutral → Alliance, Legacy still found six more covered batches in total. [Default ranking decision](adr/31-sales-rankings.md)

| Route | Ranking | Positive batches | Enough estimated volume | No estimated volume |
|---|---|---:|---:|---:|
| Neutral → Alliance | Sales | 109 | 78 (72%) | 9 |
| Neutral → Alliance | Legacy | 270 | 84 (31%) | 120 |
| Alliance → Neutral | Sales | 66 | 24 (36%) | 10 |
| Alliance → Neutral | Legacy | 92 | 20 (22%) | 21 |

## What was tested

I sampled 72 commodities and 86 single-version items from the Jan 1 00 UTC snapshot (Dec 31 Eastern). The first group took 20 commodities and 36 items with the highest seven-day Horde sales rates among rows with sales evidence. From the remaining rows I took the top 26 of each type by qualifying units at the ask on each faction, counting overlaps once. This deliberately favors active markets. Selection used a later snapshot and its vendor values, so the replay is retrospective. Merged origins and suffixes are outside this comparison.

I reconstructed books every eight hours from Dec 27 00 through Dec 31 08 UTC. I skipped Dec 29 08 because its outcome crossed the missing 15 UTC observation. The 13 remaining eight-hour outcome windows do not overlap. The same items can recur. The replay used historical price levels, the preceding 14 completed days of daily median minima, seven days of Horde sales for Legacy and the live [sales ranking rules](../README.md#comparing-prices-with-sales). Settings were one miss, a 10% drop, a 50% split and both Legacy spike rules. I counted positive batches independently for each ranking, requiring at least 1g on Alliance → Neutral. The live filters can also show a smaller score alongside a qualifying one.

A batch was covered when estimated sales over the next eight hours reached the quantity at or above the proposed faction exit before stress. I excluded possible commodity expirations and item repost suspects at their recorded prices for both methods. [Sales estimation limits](sales-estimation-rules.md) apply. The data cannot establish a personal fill, a Neutral buyer, queue position or realized profit.

## Batch size and reposts

On Neutral → Alliance, 53 of 62 sales-based batches using less than half the estimated eight-hour demand were covered, versus 25 of 47 larger batches. On Alliance → Neutral only three batches were below half, with one covered. Showing the share of demand would help assess size. There is too little evidence for a common cutoff.

I also replaced the conservative removal of the most expensive possible reposts with removal at the recorded price in the 48-hour evidence window. This changed the exit or quantity of eight qualifying Neutral → Alliance item batches and seven Alliance → Neutral batches, counting additions. Coverage stayed at 32/43 on the former route and rose from 7/20 to 8/21 on the latter. That single extra covered batch gives little reason to change the live calculation.

## Random-suffix gear

I tested the 80 suffix-bearing base items with the highest Horde sales rates. I grouped estimates by base item and exact bonus list, excluded possible reposts and used the same 13 starting hours. Of the suffix combinations with estimated sales in a lookback, 1,245 of 2,229 on Alliance and 1,344 of 2,246 on Horde reached six distinct active hours in at least one 48-hour window.

For each qualifying combination and window, I took the highest price reached in at least six separate hours. At least one estimated sale reached that price again in the next eight hours in 4,666 of 9,363 Alliance cases and 5,032 of 10,089 Horde cases (about 50% each). This tests demand only. I also screened the Jan 1 00 UTC trade snapshot at the default settings. I matched exact versions for purchase and exit prices and used 48 hours of sales for the same bonus list across origins. I used the item exit search without a historical usual price. Of 23 Neutral → Alliance rows with a price gap before stress, seven had a positive plan across six distinct suffix combinations. Of 407 Alliance → Neutral rows with a gap, 15 had a positive plan and none reached the 1g default minimum. Versions sharing demand cannot each claim it independently.

Before adding gear, replay historical purchase and exit prices by suffix with origins combined. The [bulk book endpoint](../cloudflare/live/README.md#commodity-books) does not return separate suffix ladders. Base-item demand would overstate the evidence for individual versions.

## Publication check

The live snapshot had all 16 commodity and 48 item observations for each house. Seven sampled scheduled publications across UTC midnight reported successful support reads. Compressed trade views were 1.11–1.16 MB. All 88 sampled MarketCollector invocations succeeded, with a peak of 13.8 CPU seconds against the [30-second limit](adr/28-collector-cpu.md). The log query reached its event limit. This sample does not measure cold-cache memory, SQLite usage or full-day headroom. The UI change adds no Worker requests or storage.
