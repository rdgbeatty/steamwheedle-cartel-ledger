# Expanding the sales comparison beyond commodities · Dec 23, 2026

**Status: IN PROGRESS.** The owner approved the work on Dec 23. Work items 1–5 below are done, in [ADR 23](adr/23-sealed-days.md), [ADR 25](adr/25-item-comparison.md) and [ADR 27](adr/27-merged-origins.md). Suffix gear remains. [Dec 31 demand test and repost replay](december-sales-replay.md) · [Default ranking decision](adr/31-sales-rankings.md) When this plan was written the experimental [comparison](../README.md#comparing-prices-with-sales) covered commodities only, by an AI decision in [ADR 21](adr/21-supported-trade-comparison.md). The owner asked what it would take to include other items.

**AI recommendation.** Add items in three groups, easiest first. Start recording random-suffix sales now, because that history cannot be rebuilt later.

| Group | Item IDs with Horde sales data | At least 112 sold/week | What is missing |
|---|---:|---:|---|
| **Fixed items**: one version only, such as crafted gear, bags, scrolls and many recipes | 1,931 | 686 | Cancellation tags by price, a longer evidence window |
| **Same item, different origin**: IDs whose versions differ only by context or modifier 28 | 2,324 | 749 | The above, plus an in-game check that the versions are identical |
| **Random-suffix gear**: versions differ by bonus list | 1,617 | 1,152 | Sales recorded per suffix. Today all suffixes share one total |

## Earlier to-dos

| To-do | State on Dec 23 |
|---|---|
| Check collector health, replay both rankings, review tagged sales, repeat the seven-day estimates | **Done** in the [Dec 19 review](trade-validation-review.md) for a sample. No rules or defaults changed |
| Show batch size as a share of demand and allow a smaller batch | Open |
| [Neutral route activity](neutral-route-activity.md) | Open. Feasibility checked, needs owner choices on windows and thresholds |
| Make historical sales reads cheaper, then replay more items | Open. **Blocks the item work.** Cause found below |
| Find which sales were affected by returning auctions | Open, lower priority. The latest 69 hourly batches had 0 returns among 2,211,502 missing listings. The Dec 18 event has not repeated in that window |
| Retry the Forever AH comparison | Open, not retried |

## What the data shows

Snapshot of Dec 23 at 16 UTC, plus hourly Horde sales for 14 non-commodity items over the preceding 72 hours. The sample was chosen from items with an Alliance → Horde spread, by weekly volume. 17 of its 48 reads failed, so most items have partial coverage.

- **Every non-commodity listing is one unit.** Units equalled offers in all 74,971 house books. A batch of 12 means 12 separate posts, and the Horde trader buys them one at a time.
- **Origin versions look like the same item.** The median asks of two origins of one item had a median ratio of 1.00 (1,430 pairs). Two suffixes of one item differed by 1.76 (752 pairs). Merging origins exposes 1,343 Alliance → Horde spreads that no single version shows, and removes 265 that only exist because the book was split. These are price gaps before any demand test.
- **Cancellations matter more.** 39% of estimated sales in the sample were repost suspects, against 23% for the whole Horde house over 24 hours. Two crafting writs reached 75–79%. The comparison removes possible expirations, but items never carry that tag, so it would remove nothing. Repost suspects are recorded per item and not per price.
- **Some sales are missed.** An item listing that disappears in its last time-left bucket counts as expired, even if it was bought. The sample had 5,029 expired against 2,888 sold.
- **The 16-hour window is short for slower items.** An item selling about 106 a week had four active hours at any price in only 3 of 25 windows, and never at the ask.
- **Repeat sales still look predictive.** With four or more active hours at the ask, 82 of 119 windows had repeat sales in the next eight hours. With zero or one, 8 of 36 did. Batch volume was reached in 45 of 119. The windows overlap heavily: the first group holds 7 items and 18 item-days.

**Size of the opportunity, Alliance → Neutral.** This estimate applies the comparison's exit search to seven-day Horde sales at the default settings. It has no repeat-sales test, so treat it as a ceiling.

| Group | Batches | Total | Batches of 1g or more | Total after removing 39% of sales |
|---|---:|---:|---:|---:|
| Fixed items | 139 | 69.5g | 19 | 35.4g |
| Origins merged | 90 | 35.1g | 10 | 18.8g |
| Commodities, same method | 142 | 144.5g | 33 | 92.6g |

The 29 item batches worth 1g or more need 1–15 units each. Recipes and crafting writs lead the list. The live comparison showed 64 commodity batches and 146.8g in the same snapshot. Neutral → Alliance could not be sized because the snapshot has no Alliance sales for items.

## Work, in order

1. **Read sales cheaply.** All 17 failed reads were `/api/sales` exceeding the Worker's CPU limit, while the day objects behind it answered. The endpoint pulls every item's estimates across and then keeps one. Filter by item inside `BookDay`, as the collector already does, and accept a bounded list of items.
2. **Record what items need.** Keep sold units per bonus list, and repost suspects per price. Both are additive and anonymous under the existing 90-day rule. Suffix history starts on the day this ships. Measure the added storage first.
3. **Replay before showing anything.** Use the questions below on fixed items, both routes.
4. **Add fixed items to the experimental section**, labelled separately from commodities. Exclude repost suspects from evidence and show the number of posts. Sum the longer window inside the day objects, since reading 168 Horde hours already takes 5–7 seconds per publication.
5. **Merge origins** after the in-game check. Existing base-item sales history already covers them.
6. **Add suffix gear** after at least seven days of per-suffix sales.

## Data to analyze

- **Window and threshold.** Compare 16 hours, 48 hours and 7 days, and different active-hour minimums, by weekly volume.
- **Cancellations.** Repeat the replay with repost suspects included and excluded. Look at crafting writs separately.
- **Missed sales.** Estimate how many last-bucket disappearances were purchases, for example from how often items vanish in earlier buckets.
- **Do exits hold?** Use the [Dec 19 outcomes](trade-validation-review.md#did-the-exits-hold-up): repeat sales, volume reached and price held over the next eight hours. Use more items and dates than the sample above.
- **Alliance demand for items**, to size Neutral → Alliance.
- **Origin check.** Compare tooltips in game for items listed with different origins. The [probe addon](adr/26-origin-check.md) now does this for all 3,386 listed items with several versions.

## Replay results

Replayed 2,094 single-version items on both routes every four hours from Dec 17 at 08 UTC through Dec 22 at 12 UTC (32 looks), at the default settings. Outcomes use estimated sales at or above the exit over the next eight hours, with possible reposts removed. **Covered** means those sales reached the batch size. **Filled** is the share of proposed profit whose units found a sale. The commodity rows use the shipped 16-hour rule at the same times, for commodities with a price gap.

| Route and rule | Batches per look | Covered | Nothing sold | Repeat | Price held | Filled |
|---|---:|---:|---:|---:|---:|---:|
| Alliance → Neutral, **items**, 48h and 6 hours | 45.8 | 47% | 37% | 35% | 74% | 49% |
| Alliance → Neutral, commodities | 43.9 | 40% | 22% | 58% | 40% | 43% |
| Neutral → Alliance, **items**, 48h and 6 hours | 16.5 | 56% | 34% | 41% | 71% | 51% |
| Neutral → Alliance, commodities | 26.0 | 64% | 14% | 64% | 42% | 55% |

- **Removing possible reposts matters most.** With them included, the same item rule covered 22% of batches toward Neutral and 39% toward Alliance.
- **48 hours beats 16.** At the same hourly bar, 16 hours found 7.4 batches per look toward Neutral instead of 45.8, and covered 35% of them. Going to 96 or 168 hours added batches but covered at most 4 points more of them.
- **Items are worth less in total.** Proposed profit per look was 23.6g toward Neutral and 8.6g toward Alliance, against 59.2g and 19.4g for commodities.
- **Crafting writs did worse**, covering 30% toward Neutral and 37% toward Alliance. They stay in the list.
- **An Alliance exit at 1.5 times the usual price or more covered 23%** of 43 batches. The panel already labels these as increases.

The looks overlap, so the same item repeats often: 204 items toward Neutral and 158 toward Alliance. The rule was chosen on this sample and has not been tested on later days. Single-version status and the commodity list come from Dec 23. Usual prices used the days downloaded, from Dec 11. Results describe the market and cannot show that a particular post would sell. Missed last-bucket sales remain unmeasured, so item sales are likely understated.

## Replay of merged origins

After the [origin check](adr/26-origin-check.md), replayed 2,556 more items the same way, at the same 32 times and with the rule already chosen above. 1,675 were listed from several origins and 881 in one non-plain version. Each item's origins were read as one book.

| Route | Batches per look | Items | Covered | Nothing sold | Repeat | Price held | Filled | Profit per look |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Alliance → Neutral | 40.2 | 147 | 51% | 24% | 52% | 73% | 61% | 19.9g |
| Neutral → Alliance | 25.6 | 227 | 57% | 35% | 36% | 69% | 54% | 13.3g |

These results come from items the rule was not tuned on, though from the same days. Batches of 1g or more did worse, covering 36% toward Neutral and 45% toward Alliance. Recipes supply 60% of the proposed profit toward Neutral. The profit figures assume each route's batches could all be posted, and the looks overlap.
