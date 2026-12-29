# ADR 29 — Show estimated sales in the Data browser

**Owner decision (Dec 28, 2026).** The owner requested estimated sales in place of Alliance and Horde stock and offers, with a hover breakdown of the estimates. Neutral retains stock and offers.

**AI decision.** Show estimated units sold across all variants of the base item during covered hours of the last seven days, using the trade score’s lookback. Leave gaps unfilled and show unknown when there is no coverage. The breakdown separates flagged sales, earlier estimates without tags and archive estimates from other sales. It shows relists and expirations separately under the [existing rules](../sales-estimation-rules.md). Include the totals in the [market download](../../cloudflare/live/README.md#storage) so sorting spans every page and browsing needs no additional requests.
