# ADR 15 — Manual Cycle Finder

**Owner decision.** Implement the manual commodity cycle finder proposed for the Pages item-history dialog. Use the trial period to align hourly observations for one base item and one auction house, then test a chosen pattern on later dates. [Replay scenarios](../shortage-watch-briefing.md#manual-cycle-finder-replay)

**AI decision.** Default to seven UTC dates, a 24-hour trial period with a 1–168 hour slider, and the ask at 20 cumulative buyout units. Keep the start hour fixed and the dates in browser memory with the existing source-hour expiry. Fetch reserved UTC dates only after locking the test, and count a cycle as complete only if every phase has an ask under the locked measure. The Pages frontend uses the existing date-scoped endpoint on Workers Free. Heatmap and timeline selections reuse the inspected hourly ladder in Book depth. [Endpoint contract](../../cloudflare/live/README.md#commodity-books) · [Replay and UI tests](../../test/ui.test.mjs)
