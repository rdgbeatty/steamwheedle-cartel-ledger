# ADR 31 — Open both trading routes with sales-based rankings

**Owner decision (Dec 31, 2026).** The owner uses the sales comparison exclusively and asked to make it the default on both routes, with Legacy collapsed. This supersedes the opt-in presentation in [ADR 21](21-supported-trade-comparison.md). Both ranking methods, their filters and the underlying sales rules remain available unchanged.

**AI decision.** Put the original result counts beside Legacy and direct readers there when a snapshot lacks sales evidence. Keep the sales ranking collapsible so either table can be used alone. The [December replay](../december-sales-replay.md) found better batch coverage on both routes and some additional opportunities in Legacy. The change uses the existing trade download and requires no collector changes.
