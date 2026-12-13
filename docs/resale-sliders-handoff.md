# Neutral → Alliance slider handoff

**Status.** Implemented in `065d9e3`. See the [current controls and calculation](../README.md#neutral--alliance) and [ADR 22](adr/22-neutral-resale-sliders.md).

**Owner decision (Dec 12, 2026).** Implement independent deposit and price-drop sliders on Neutral → Alliance. Help the trader see which neutral offers still make money after failed Alliance listings and a worse exit price. Preserve [the original trade model](adr/04-alliance-neutral-strategy.md) at zero stress. Leave the other route, historical spread streaks, sales classifier, stock filters and spike research alone. This is a Pages change using the loaded snapshot.

**AI proposal.** Reuse the visual treatment of the [opposite route](alliance-neutral-score-spec.md) with separate state. Use “Lost deposits” (0–5 failed 8-hour Alliance posts, step 1, initially 1) and “Price drop” (0–50%, step 1%, initially 10%). Label the 8-hour assumption. These defaults are suggestions. No duration selector, extra filters or network requests needed. The [community measurements](https://wowfah.com/guides/wow-forever-auction-house-cut-and-deposit) give faction rates of 5%, 20% and 60% of vendor value. Mapping the middle rate to 8 hours is inferred. Model proportional deposits and fees, disclosing that this ignores per-post minimums and rounding.

## Calculation and UI

1. Extend [neutralResale](../shared/resale.mjs) with optional settings defaulting to zero for existing callers. Pass UI settings explicitly. Use copper, with drop as a fraction. For each neutral level of quantity q and exact totalBuyout C compute

   ~~~
   target = alliance.minBuyout × (1 − drop)
   gross = target × q
   fee = 0.05 × gross
   lost = misses × 0.20 × row.sellPrice × q
   profit = gross − fee − lost − C
   ~~~

   The purchase price is already the buyer's full cost. The successful deposit returns. Charge the Alliance cut once. The opposite route's Blackwater rate, fallback sale fee and trader split do not apply. Keep all safety and depth checks, including on excluded levels. Sum strictly positive levels only, with existing break-even tolerance. Recompute units, offers, costs, margin (profit / stressed gross) and sort on full precision. Keep displayed asks and stock raw.
2. A sellPrice of zero is known. Missing or invalid vendor data must still work at zero misses. Above zero, report “Deposit unknown” separately from unpriced rows and exclude from stressed rankings. Never substitute Classic data.
3. In [index.html](../public/index.html) and [app.mjs](../public/app.mjs), follow the existing range inputs and renderResale event handlers. Update accessible values, reset pagination and recompute on input. Keep the settings across refreshes and tab switches. Update the profit header, margin label, summary, empty state, tooltips and showProfit dialog. Show raw ask, stressed target, vendor value, assumed rate and lost deposits by level and total. Explain that all retained units still have to sell. Check narrow layouts and update the [README](../README.md#neutral--alliance).

## Acceptance

- In [the Copper Ore fixture](../test/resale.test.mjs), zero settings give 5 units and 1,050c profit. Set sellPrice to 100c. At one miss and 10% drop, only the 2 units at 500c survive. Gross 1,800c less 90c fee, 40c lost and 1,000c cost gives 670c. Verify individual sliders, zero and missing vendor data, exact break-even, malformed depth and a change in sort order.
- Exercise both sliders in the Pages DOM tests, including independent tabs, dialog reconciliation and zero reset. Run npm run check and npm test. Follow AGENTS.md for decision records, verification, commit and push. No Worker deployment is needed.

## Integration with the Dec 12 comparison

The [optional comparison](adr/21-supported-trade-comparison.md) now uses the validated resale ladder in shared/price-support.mjs. When adding the sliders, pass the same settings to renderSupport on resale and apply the same drop and lost-deposit arithmetic in directPlan for each candidate exit. Keep the support test at the original candidate price and apply stress once. Update the panel's zero-stress explanation and tests. Preserve the four-hour evidence requirement, coverage checks and eight-hour batch cap.
