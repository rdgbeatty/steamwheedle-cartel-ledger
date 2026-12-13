# ADR 12 — Serve selected daily books from the existing archive

**Owner decision.** Implement a date-scoped query against the existing history database for the shortage watch. Discuss the frontend with the owner before building it. Let the browser keep a rolling copy and do the analysis locally. [Shortage watch briefing](../shortage-watch-briefing.md)

**AI decision.** Stream one UTC date of selected base-item buyout ladders from the existing BookDay object. Accept an explicit item list or use the latest commodity item IDs captured in the existing expiring collector metadata. This makes older books usable before the archive has any historical feed-membership records. Let conditional requests check publication versions before decoding blocks. A shared response cache can be added if actual reads and latency justify it. [Endpoint contract and operations](../../cloudflare/live/README.md#commodity-books)
