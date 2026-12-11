# Steamwheedle Cartel Ledger

The [GitHub Pages app](https://rdgbeatty.github.io/steamwheedle-cartel-ledger/) is the production trading interface for US PvP Alliance 110, Horde 113 and Neutral 116. Select an item name to open its price history, including equipment variants. For base items, select **Book depth** to see listed stock by price and hour, compare the selected ladder with the previous observed book, or switch houses. The date picker uses UTC. Cloudflare checks Blizzard every five minutes and publishes when the market books or item catalog change. The archive retains anonymous price levels for up to 90 days. [Book depth decision](docs/13-book-depth.md) · [Collector operations](cloudflare/live/README.md)

Use **Refresh** to check for the latest published snapshot. Expand **Last collection** to see the per-house source times. The details stay open when the snapshot or a known source price is over four hours old.

## Data browser and category filters

**Data browser**, the third data tab, shows item names/IDs and categories, then prices, buyout stock and offer counts for **Alliance, Horde and neutral**. It applies no trade analysis, fees, profit thresholds or volume gates. Choose minimum or quantity-weighted median buyout, search by name, ID or category, and click column headings to sort. Unavailable markets, bid-only listings and confirmed stockouts are distinguished.

**Only listed items** is checked initially and includes bid-only listings. Uncheck it to browse every catalog item, including items absent from the current auction books. Equipment variants remain separate; hover the item name for the API's variant details. Items absent from static search remain visible by ID in **Unknown** instead of being silently discarded. They cannot be assigned a reliable name/category from auction data alone.

All three tables have independent **category checkboxes**, with **All** and **None** shortcuts, inside an expandable Categories area. Select any combination; matching categories are combined with OR. Categories come from the full snapshot, not just profitable or currently searched rows, so filtering does not hide filter choices. Trade-goods subcategories such as cloth, leather, herbs and ores remain selectable alongside weapons, armor, consumables and other classes. New categories join an All selection automatically; explicit selections are preserved across snapshot updates.

Each table renders **100 rows per page**. Filters and sorting apply to the complete dataset before pagination, and changing them returns to page one. Browsing, searching, checking categories and changing pages use the loaded snapshot. [Hosted interface decision](docs/07-hosted-market-app.md)

Click an item name in any market table to see its price history. Solid lines join adjacent observations, and dashed lines interpolate across missing prices. Scrub the timeline to inspect the recorded price, buyout stock and market coverage for an hour. [Price history decision](docs/09-price-history-modal.md)

## Neutral → Alliance

This page lists only neutral buyout opportunities with positive expected profit when every purchased unit sells at the **current Alliance minimum unit ask**, less a **5% Alliance sale fee**. Its target always uses the minimum, independently of the comparison page's minimum/median setting.

Columns show item/category, Alliance and neutral minimum unit asks, both houses' buyout stock/offer counts, **Expected profit**, and **Expected margin**. The default sort ranks total profit highest first. Expected margin divides expected profit after fees by gross Alliance revenue for the profitable listings. Stock includes all buyout listings and measures available supply. Profit displays in gold with three significant figures and k/M/B/T suffixes. Sorting uses the full value.

**Filter low volume** is an optional checkbox above the table, initially off. When enabled it requires at least **1,000 Alliance buyout units**, with an editable minimum. It checks the destination market's stock as a supply proxy, not actual units sold/day. It does not require a minimum neutral stock: one cheap neutral listing can still be a valid purchase. The filter hides opportunities without changing their expected-profit math, and does not issue API requests. Unknown Alliance stock is excluded while the filter is on.

For each neutral price level, the calculation is:

```text
gross revenue = Alliance minimum unit ask × level quantity
sale fee = gross revenue × 5%
level profit = gross revenue − sale fee − neutral purchase cost
expected profit = sum of strictly positive level profits
```

The click-open **ⓘ** beside each profit shows a table of profitable price levels, unit/offer counts, exact purchase costs, Alliance gross proceeds, the negative 5% deduction and profit, plus totals. Equal-price offers are grouped; whole-stack buyouts retain their original total purchase costs. Duplicate auction IDs across item/commodity books are counted once, bid-only listings are excluded, and item variants remain separate. Break-even and loss-making levels do not contribute. The model applies exactly 5% proportionally; individual fee rounding, deposits, relisting costs and future price changes are excluded.

## Alliance → Neutral opportunities

The owner can move goods between Alliance and neutral, but cannot transfer them to a Horde character. Horde prices are a reference for an independent trader's onward resale. This page uses editable **filters**, without imposing a trader buffer or adding a desired margin to estimated profit.

Defaults require Alliance's price below Horde's, **1,000 units on both faction markets**, positive profit after both fees and at least **1g of profit × volume**. The visible **Filter low volume** checkbox starts enabled; unchecking it removes the volume minimum but keeps the profit filters and volume multiplier. Expand **Trade filters** to change minimum units, both/either-market matching, minimum profit per unit and minimum profit × volume, or restore defaults. Minimum buyout is the initial price basis; the optional median basis updates all page-one comparisons and calculations.

**Profit × volume**, ranked largest first and shown beside the item, is:

```text
maximum neutral price = Horde ask × 0.95  (other trader breaks even)
maximum profit for you / unit = maximum neutral price × 0.85 − Alliance cost
profit × volume = maximum profit / unit × min(Alliance volume, Horde volume)
```

This is a **ceiling on your opportunity**, not your realized profit or an assumption that another trader will accept zero earnings. Both cuts use their actual sale-price bases. Your own profit at a chosen neutral price N is `0.85 × N − Alliance cost`; the other trader's is `0.95 × Horde ask − N`. Click **ⓘ** to see the fee calculation, the multiplier and both traders' margins at the current neutral minimum, which may be negative. Missing neutral prices do not prevent a faction opportunity score; they leave the current-neutral-price scenario unknown.

The volume multiplier is the smaller of the **Alliance and Horde listed buyout stock**. The volume filter can check both faction markets or either one. The score measures an opportunity ceiling using the available supply.

**Margin** divides the maximum profit per unit after both fees by the gross neutral sale price at the trade ceiling. Each market's price and stock share a group in the table. Profit scores use three significant figures in gold. Profit and margin sort at full precision. Deposits, relisting, price changes and neutral sell-through are outside this score. [Trade screening decision](docs/04-alliance-neutral-strategy.md)

The catalog queries **Forever's static item search across all classes**. Live exploration found that an unfiltered search returns 1,000 results with `resultCountCapped: true` despite `pageCount: 1`. Collection therefore traverses ascending item-ID ranges (`orderby=id`, `id=[lastId+1,]`, 1,000 results/request), rather than treating the first page as complete. Repeated or unordered IDs, malformed responses and range failures abort catalog publication. No per-item metadata request or Retail/Classic fallback is used. Names ending in **Ore** receive the Ores filter label, but naming/category rules never exclude items. Bars, stones, other trade goods and all other classes are included.

Blizzard's auction endpoints return whole house documents, so a collection downloads both items and commodities for the fixed houses, then retains summaries for **every auctioned item**, including IDs absent from static search, plus anonymous neutral price levels. It does not request each item price individually; all-item coverage and depth add no auction requests. The integration author's [current Forever notes](https://blizzard.pinta.land/forever/auctions/) document the separate books and ruleset/house ambiguity. The owner has since confirmed a successful live discovery/collection; the [mapping note](docs/02-us-pvp-markets.md) records the evidence behind the locked IDs.

## Missing item names

**Item #ID** means that auction data exists for the ID but the Forever static catalog did not supply a name. Live probes confirmed this is an upstream coverage gap: `/data/wow/item/2072`, `/647`, `/287039`, `/1604`, `/942` and `/13057` returned 404 in `static-forever-us`, while `/data/wow/item/2770` resolved to Copper Ore. Exact item search for #2072 returned no results, and a narrow ID range also omitted missing equipment IDs. Retrying every unknown ID would spend thousands of requests without a demonstrated source of names.

The [Forever API integration author's original report](https://us.forums.blizzard.com/en/blizzard/t/wow-forever-api-what-works-so-far-plus-a-ts-client/60334) independently documents missing metadata for auctioned items, including older equipment. The saved all-item validation had 3,062 unnamed IDs; equipment variants multiply their number of table rows. The app now labels these rows **Name unavailable in Forever API**, with an explanatory tooltip while preserving prices, profit and variant identity. Category checkboxes allow excluding Unknown if desired. Full names would require Blizzard to fill the gap or a separately verified and permitted Forever-specific metadata source; no other edition is used as a substitute.

## Neutral-house diagnostic

Run `npm run inspect:neutral` with `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET` in the shell, or with existing credentials in the ignored `.wow-local/private/credentials.json` file. The CLI compares Stranglekelp (#3820) in every advertised US neutral house. It prints exact buyout prices, stack sizes, offer counts, and source timestamps as Markdown. Follow the printed source-data expiry if saving the report. Compare several prices and stack sizes against the game to check the house mapping. [Shared request budget setup](cloudflare/live/README.md#operating-the-collector)

## To do

- Implement the [Alliance → Neutral trade score](docs/alliance-neutral-score-spec.md). The ID classifier, vendor values and archive backfill are built; the snapshot fields and Pages table remain.
- **2027-03-10:** Retire the temporary archive sales estimator: delete `shared/archive-sales.mjs`, the collector's `backfillSales` and `/api/collector/backfill`, and the **archive** method badge. The auction-ID classifier started on 2026-12-10. [Archive estimator](docs/alliance-neutral-score-spec.md#archive-estimator-temporary)
- After the ID-based sales classifier ships, build [neutral route activity](docs/neutral-route-activity.md).
- Decide how Alliance → Neutral should treat Horde price spikes versus steady trades. [Deferred items](docs/alliance-neutral-score-spec.md#deferred)
- Investigate Cloudflare backups and rehearse a restore of market books and their expiring keys while preserving the retention policy.

## Validation and limitations

```sh
npm test
npm run check
npm test --prefix cloudflare
```

Use Node 24 for the Cloudflare suite. The Pages UI tests build the static artifact and exercise the shipped JavaScript with synthetic snapshot, history and book responses in a DOM harness. The Worker tests cover collection and publication with synthetic feeds and temporary storage.

An authenticated November 17 probe found **17,733 catalog items in 18 range requests** and **3,062 auctioned IDs missing from the catalog**. An isolated live check verified that the immediate cooldown costs zero upstream requests and that an unchanged six-document check preserves the snapshot. [Collection decision](docs/03-collection-freshness.md)
