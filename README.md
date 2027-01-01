# Steamwheedle Cartel Ledger

The [GitHub Pages app](https://rdgbeatty.github.io/steamwheedle-cartel-ledger/) is the production trading interface for US PvP Alliance 110, Horde 113 and Neutral 116. Select an item name to open its price history, including equipment variants. For base items, select **Book depth** to see listed stock by price and hour, compare the selected ladder with the previous observed book, or switch houses. The date picker uses UTC. Cloudflare checks Blizzard every five minutes and publishes when the market books or item catalog change. The archive retains anonymous price levels for up to 90 days. [Book depth decision](docs/adr/13-book-depth.md) · [Collector operations](cloudflare/live/README.md)

Use **Refresh** to check for the latest published snapshot. Expand **Last collection** to see the per-house source times. The details stay open when the snapshot or a known source price is over four hours old.

## Data browser and category filters

**Data browser**, the third data tab, shows prices for all three markets, seven-day estimated sales for **Alliance and Horde**, and stock and offers for **neutral**. Sales count units across all variants of a base item during covered hours. A zero means no sales were recorded in those hours. Unknown means coverage is missing. Hover over, focus or tap the info button beside a total to see the [sales breakdown](docs/adr/29-browser-sales.md).

The browser applies no trade analysis, fees, profit thresholds or volume gates. Choose minimum or quantity-weighted median buyout, search by name, ID or category, and click column headings to sort. Unavailable markets, bid-only listings and confirmed stockouts are distinguished.

Check **Search by list** and enter one full item name per line. For example, `Healing Potion` matches only that name and excludes `Minor Healing Potion`. Capitalization, surrounding spaces, blank lines and duplicates are ignored. Categories and **Only listed items** still apply. For multiple names, the browser shows how many names passed the filters and how many item variants they cover.

Give the list a name and choose **Save list locally**. Use the dropdown to switch between saved lists or **New list** to start another. If you saved a list before named lists were available, it appears as **My list**. Lists stay in this browser. After a reload, the most recently saved list opens when you check **Search by list**.

When editing a list, choose **Update list** to save your changes, **Save as…** to make a separate copy, or **Restore** to undo the edits. Unsaved edits survive switching lists in the open tab and disappear on reload. Use **Rename** or **Delete list** on a saved list. Uncheck **Search by list** to return to your regular search.

**Only listed items** is checked initially and includes bid-only listings. Uncheck it to browse every catalog item, including items absent from the current auction books. Equipment variants remain separate; hover the item name for the API's variant details. Items absent from static search remain visible by ID in **Unknown** instead of being silently discarded. They cannot be assigned a reliable name/category from auction data alone.

All three tables have independent **category checkboxes**, with **All** and **None** shortcuts, inside an expandable Categories area. Select any combination; matching categories are combined with OR. Categories come from the full snapshot, not just profitable or currently searched rows, so filtering does not hide filter choices. Trade-goods subcategories such as cloth, leather, herbs and ores remain selectable alongside weapons, armor, consumables and other classes. New categories join an All selection automatically; explicit selections are preserved across snapshot updates.

Sales rankings show **25 rows** initially and **Show more** adds 25. Legacy tables and the Data browser show **100 rows per page**. Filters and sorting apply to the complete dataset before pagination, and changing them returns to page one. Browsing, searching, checking categories and changing pages use the loaded data. The trade tables load first. The full item list, about 1 MB, downloads when you open the Data browser. [Hosted interface decision](docs/adr/07-hosted-market-app.md) · [Split download](docs/adr/24-split-snapshot.md)

Click an item name in any market table to see its price history. Solid lines join adjacent observations, and dashed lines interpolate across missing prices. Scrub the timeline to inspect the recorded price, buyout stock and market coverage for an hour. [Price history decision](docs/adr/09-price-history-modal.md)

## Comparing prices with sales

Both routes open with commodities and items ranked by profit supported by recent sales. Expand **Legacy** below for the original rankings, including when a snapshot lacks sales evidence. [Decision](docs/adr/31-sales-rankings.md) · [December replay](docs/december-sales-replay.md) Search, categories and profitable observations apply. On Alliance → Neutral either score can satisfy the profit filters. Set both profit minimums to zero to inspect every candidate. Expand a price assessment for the tested prices and counts before and after excluding possible expirations.

- **Ask assessment.** Compare the Alliance minimum or Horde 5th-percentile ask with the median of daily median minimums over 14 completed UTC days. A rise of at least 20% with support is a **Supported increase**. Without support it is an **Unsupported increase**. Other asks show **Established** or **Weak demand**. Fewer than three listed days give a short-history label. An unsupported ask can still have a profitable lower exit.
- **Evidence.** Over the last 16 source hours, require at least 12 distinct covered hours, 12 hours of elapsed coverage and the latest interval. Only tagged auction-ID estimates count. Require remaining units at or above the proposed exit in at least four distinct hours. Removing possible expirations is a sensitivity check. Cancellations can still appear as sales, relists can conceal purchases and activity between observations is invisible. [Sales rules](docs/sales-estimation-rules.md)
- **Profit.** Test the current ask, the usual price when lower, the fourth-highest hourly peak and up to eight volume quantiles below the ask. At each supported exit, cap purchases at eight hours of estimated demand (eligible units × 8 / covered hours, rounded down). Take only profitable units from the cheapest levels. Show the highest positive profit among tested exits. Direct resale applies the price drop to each candidate exit and deducts the 5% Alliance fee and lost deposits. The demand test uses the candidate price before the drop. The other direction uses the supported Horde exit before the split, misses and drop. The neutral column shows competing units at or below the proposed list price and estimated eight-hour activity at any price. Quiet neutral markets remain eligible.
- **Items.** Use **Type** to show commodities, items or both. Items need sales at the exit in 6 distinct hours of the last 48, with 36 covered hours. Possible reposts are removed instead of possible expirations. Each unit is its own post. Versions that differ only by origin are combined into one row, which the original tables still list separately. The profitable-observations filter hides combined rows. Suffix gear and 94 recipes whose origins could not be checked are left out. Items are less certain than commodities: in about a quarter to a third of replayed batches nothing sold at the exit in the next eight hours. [Items](docs/adr/25-item-comparison.md) · [Combined origins](docs/adr/27-merged-origins.md) · [Replay](docs/item-comparison-plan.md#replay-results)
- **Discovery.** Nearby stock counts destination units through 105% of its minimum. High demand / low competition selects at least 1,000 estimated units per eight hours at the chosen exit and nearby stock below one quarter of that volume. Competition has no effect on profit. These estimates describe the market. They cannot guarantee that your batch will sell.

[Decision and research](docs/adr/21-supported-trade-comparison.md) · [Dec 19 trade review](docs/trade-validation-review.md)

## Neutral → Alliance

This page ranks neutral buyout opportunities by the profit left after a lower Alliance sale price, the **5% Alliance sale fee** and failed Alliance posts. **Lost deposits** selects 0–5 failed 8-hour posts and starts at 1. **Price drop** reduces the current Alliance minimum ask by 0–50% and starts at 10%. Set both to zero for the original minimum-ask calculation. The settings are independent of Alliance → Neutral and retained across tab switches and refreshes in the same browser tab.

The **Legacy** table shows raw minimum asks and buyout stock for both houses. Profit sums the qualifying levels, and **Adjusted margin** divides that profit by gross Alliance proceeds for those levels at the adjusted target. Profit displays in gold with three significant figures. Sorting uses full values. Items with unknown vendor value are counted separately as **Deposit unknown** while lost deposits are above zero. A vendor value of zero is valid.

**Filter low volume** is an optional checkbox above the table, initially off. When enabled it requires at least **1,000 Alliance buyout units**, with an editable minimum. It checks the destination market's stock as a supply proxy, not actual units sold/day. It does not require a minimum neutral stock: one cheap neutral listing can still be a valid purchase. The filter hides opportunities without changing their expected-profit math, and does not issue API requests. Unknown Alliance stock is excluded while the filter is on.

Legacy uses the following calculation at each neutral price level. The sales ranking uses the supported exit in place of the minimum ask and caps the batch by demand.

```text
target = Alliance minimum unit ask × (1 − price drop)
gross revenue = target × level quantity
sale fee = gross revenue × 5%
lost deposits = failed posts × 20% × vendor sell value × level quantity
level profit = gross revenue − sale fee − lost deposits − neutral purchase cost
expected profit = sum of strictly positive level profits
```

In Legacy, click **ⓘ** to see the raw ask, adjusted target, vendor value, costs and proceeds for each profitable level and in total. All retained units must sell at the adjusted target, and the successful deposit returns. The 20% 8-hour deposit rate is inferred from [community measurements](https://wowfah.com/guides/wow-forever-auction-house-cut-and-deposit). Fees and deposits are proportional and ignore per-post minimums and rounding. Equal-price offers are grouped using exact whole-listing costs. Bid-only offers and break-even or loss-making levels are excluded from profit. [Slider decision](docs/adr/22-neutral-resale-sliders.md)

## Alliance → Neutral opportunities

The owner can move goods between Alliance and neutral, but cannot transfer them to a Horde character. An independent Horde-side trader buys the owner's Blackwater post and resells it on Horde. Each row is scored by the gold the owner would make from **one 8-hour Blackwater post**, after the cost of failed posts and an adverse price move. [Score spec](docs/alliance-neutral-score-spec.md) · [ADR 18](docs/adr/18-alliance-neutral-score.md)

Three controls sit above the table. **Your share** *r* sets how the profit per unit is divided with the Horde-side trader; 50% gives both the same gold per unit. **Misses** *k* (0–5) charges failed posts. Bars beside it show how many Legacy trades qualify at each setting. **Price drop** *x* (0–50%) stresses the neutral price. The defaults are 50%, 1 miss and 10%.

```text
H = supported Horde exit, or the Horde 5th-percentile ask in Legacy before spike rules
Ā = average cost of the Alliance batch
N = (0.95·r·H + (1 − r)·Ā) / (0.85 + 0.15·r)   neutral list price
π = 0.85·N − Ā                                 your profit per unit when the post sells
τ = 0.95·H − N                                 the Horde trader's profit per unit
D = vendor sell price                          8-hour Blackwater deposit per unit
M = D + 0.05·Ā                                 one miss: lost deposit, then sold back on Alliance
Score = units × (π − k·M − 0.85·x·N)
```

The batch takes the cheapest Alliance units that add to the score, up to **8 hours of estimated Horde sales**. Neutral sales do not limit it, because trading into inactive markets is part of the strategy. In Legacy, pips under the score show the **miss cushion** π / M, the number of failed posts one sale covers. The deposit rate is a community measurement, not confirmed by Blizzard. [wowfah measurements](https://wowfah.com/guides/wow-forever-auction-house-cut-and-deposit)

Legacy Horde sales are 7-day estimates from consecutive auction feeds, recorded as units sold per hour. Commodities before Dec. 11, 2026 use the temporary **archive** estimate. A cancel-and-repost at a lower price counts as a relist, so **sold units are a lower bound**. [Sales estimation rules](docs/sales-estimation-rules.md)

The Legacy table shows the batch with its Alliance cost, the neutral list price *N*, both traders' profit per unit and margin π / N. It also shows Alliance and Horde prices with their stock, Horde sales per 8 hours with the estimate method, and the neutral minimum ask, which shows competing offers. **ⓘ** opens the batch levels and the full derivation. Rows that cannot be scored follow these rules:

- **Sales unknown:** there is no estimate in the last 7 days. These rows are listed after scored rows, with the reason.
- **No estimated Horde sales:** the batch cap is zero. These rows are excluded and counted in the summary line.
- **Deposit unknown:** the item has no vendor value. These rows are scored at 0 misses and hidden above 0.

**Spike rules** guard against Horde asks that nobody pays. Thin Horde books often list a few overpriced units, which used to top the table. The dropdown offers four settings:

- **Usual price + sales at price** (default) applies both rules below.
- **Usual price only** sets H to the lower of the current 5% ask and the usual price. The usual price is the median of the last 14 complete days' median hourly Horde minimum.
- **Sales at price only** caps the batch at Horde units sold in 8 hours at or above the Horde trader's break-even, N / 0.95. Sold units are a lower bound, so this rule is strict.
- **None** scores the current ask.

When the usual-price rule is off, the usual price appears under the Horde ask. A **SPIKE?** badge marks rows whose ask is more than 1.5× the usual price, or where no Horde sale in 7 days reached the needed price. Its tooltip gives the reason.

**Trade filters** keep categories, search, Alliance price below Horde, minimum profit per unit and a **minimum score** (1g by default). **Profitable observations** remains available as a second steady-trade screen. Scores use minimum-buyout ladders, so this tab has no price-basis selector. [Trade screening decision](docs/adr/04-alliance-neutral-strategy.md)

The catalog queries **Forever's static item search across all classes**. Live exploration found that an unfiltered search returns 1,000 results with `resultCountCapped: true` despite `pageCount: 1`. Collection therefore traverses ascending item-ID ranges (`orderby=id`, `id=[lastId+1,]`, 1,000 results/request), rather than treating the first page as complete. Repeated or unordered IDs, malformed responses and range failures abort catalog publication. No per-item metadata request or Retail/Classic fallback is used. Names ending in **Ore** receive the Ores filter label, but naming/category rules never exclude items. Bars, stones, other trade goods and all other classes are included.

Blizzard's auction endpoints return whole house documents, so a collection downloads both items and commodities for the fixed houses, then retains summaries for **every auctioned item**, including IDs absent from static search, plus anonymous neutral price levels. It does not request each item price individually; all-item coverage and depth add no auction requests. The integration author's [current Forever notes](https://blizzard.pinta.land/forever/auctions/) document the separate books and ruleset/house ambiguity. The owner has since confirmed a successful live discovery/collection; the [mapping note](docs/adr/02-us-pvp-markets.md) records the evidence behind the locked IDs.

## Missing item names

**Item #ID** means that auction data exists for the ID but the Forever static catalog did not supply a name. Live probes confirmed this is an upstream coverage gap: `/data/wow/item/2072`, `/647`, `/287039`, `/1604`, `/942` and `/13057` returned 404 in `static-forever-us`, while `/data/wow/item/2770` resolved to Copper Ore. Exact item search for #2072 returned no results, and a narrow ID range also omitted missing equipment IDs. Retrying every unknown ID would spend thousands of requests without a demonstrated source of names.

The [Forever API integration author's original report](https://us.forums.blizzard.com/en/blizzard/t/wow-forever-api-what-works-so-far-plus-a-ts-client/60334) independently documents missing metadata for auctioned items, including older equipment. The saved all-item validation had 3,062 unnamed IDs; equipment variants multiply their number of table rows. The app now labels these rows **Name unavailable in Forever API**, with an explanatory tooltip while preserving prices, profit and variant identity. Category checkboxes allow excluding Unknown if desired. Full names would require Blizzard to fill the gap or a separately verified and permitted Forever-specific metadata source; no other edition is used as a substitute. The owner's Forever game client is such a source: the **Ledger Item Probe** addon reads names, classes and vendor prices for these IDs. The collector merges its results into the catalog, so these items now have names, categories and Blackwater deposits. After each Forever client patch, run `node tools/item-probe.mjs install`, type `/ledgerprobe` in game, wait for **done**, type `/reload`, run `node tools/item-probe.mjs import`, then commit and deploy. `node tools/item-probe.mjs uninstall` removes the addon afterwards. [ADR 19](docs/adr/19-game-client-items.md)

## Neutral-house diagnostic

Run `npm run inspect:neutral` with `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET` in the shell, or with existing credentials in the ignored `.wow-local/private/credentials.json` file. The CLI compares Stranglekelp (#3820) in every advertised US neutral house. It prints exact buyout prices, stack sizes, offer counts, and source timestamps as Markdown. Follow the printed source-data expiry if saving the report. Compare several prices and stack sizes against the game to check the house mapping. [Shared request budget setup](cloudflare/live/README.md#operating-the-collector)

## To do

- **2027-03-10:** Retire the temporary archive sales estimator: delete `shared/archive-sales.mjs`, the collector's `backfillSales` and `/api/collector/backfill`, and the **archive** method badge. The auction-ID classifier started on 2026-12-10. [Archive estimator](docs/alliance-neutral-score-spec.md#archive-estimator-temporary)
- Test showing batch size as a share of eight-hour demand and recalculating profit for a smaller batch. [Dec 19 findings and priorities](docs/trade-validation-review.md)
- Build [neutral route activity](docs/neutral-route-activity.md) using favorable offers and their outcomes. Keep quiet routes eligible.
- Replay exact suffix purchase and exit prices before adding gear. [Suffix demand and per-price repost results](docs/december-sales-replay.md)
- Retry the [Forever AH check](docs/trade-validation-review.md#outside-comparison) when available.
- Check which removal classifications are affected by [returning auctions](docs/trade-validation-review.md#collector-and-returning-auctions) within the existing 24-hour limit.
- Investigate Cloudflare backups and rehearse a restore of market books and their expiring keys while preserving the retention policy.

## Validation and limitations

```sh
npm test
npm run check
npm test --prefix cloudflare
```

Use Node 24 for the Cloudflare suite. The Pages UI tests build the static artifact and exercise the shipped JavaScript with synthetic snapshot, history and book responses in a DOM harness. The Worker tests cover collection and publication with synthetic feeds and temporary storage.

An authenticated November 17 probe found **17,733 catalog items in 18 range requests** and **3,062 auctioned IDs missing from the catalog**. An isolated live check verified that the immediate cooldown costs zero upstream requests and that an unchanged six-document check preserves the snapshot. [Collection decision](docs/adr/03-collection-freshness.md)
