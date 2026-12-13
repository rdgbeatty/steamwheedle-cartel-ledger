# ADR 22 — Neutral → Alliance resale sliders

**Owner decision (Dec 12, 2026).** Add independent lost-deposit and price-drop controls to Neutral → Alliance. Preserve the original minimum-ask calculation when both controls are zero. Use the loaded snapshot and carry the same settings into the [supported-price comparison](21-supported-trade-comparison.md). [Handoff](../resale-sliders-handoff.md)

**AI decision.** Start at one failed 8-hour post and a 10% price drop. Use a proportional 20% vendor-value deposit per failed post, inferred from the [community measurements](https://wowfah.com/guides/wow-forever-auction-house-cut-and-deposit), and apply the 5% Alliance cut to the adjusted sale target. Retain settings in the current browser session. Preserve the comparison's evidence threshold at each original candidate price and apply stress once when calculating profit. [Calculation and controls](../../README.md#neutral--alliance)
