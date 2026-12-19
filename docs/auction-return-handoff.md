# Handoff · Blackwater auction omissions · December 12, 2026

**[Dec 19 review](trade-validation-review.md#collector-and-returning-auctions).** All three houses showed a synchronized return. The next question is which estimates were affected.

## Original brief

**Start here.** The first live batches were verified on Dec. 12. See the [trade validation handoff](trade-validation-handoff.md#last-verified-state) for that result, then use the procedure below to measure how often auction IDs return after disappearing. Read [sales estimation rules](sales-estimation-rules.md) before interpreting counts. The owner approved the diagnostic, push and deployment and confirmed Workers Free. Any change to owner-approved sales rules needs a separate decision.

## Live state at handoff

Commit `970c914` is on main. Cloudflare Worker `gathering-ledger` version `550e6046-aa8a-459d-bdcd-07a433a5753e` deployed around 22:14 UTC Dec 12 (5:14 p.m. Eastern). The manual run reused cached feeds, and the 22:15 scheduled poll saw unchanged sources around 21:29 UTC. Public status, snapshot (92,878 rows), history, sales and privacy checks passed. **No changed feed or diagnostic batch had been verified before handoff.** The first expected fresh publication was around 22:30 UTC. A first batch can record removals. A subsequent changed feed can detect returns.

The [collector](../cloudflare/live/collector.mjs) writes the normal estimate before checking returns. [The diagnostic](../cloudflare/live/returns.mjs) stores missing IDs and quantities in private EXPIRY KV, with an absolute deadline 24 hours after the earlier feed source. It compares fresh arrivals against eligible batches newest first, once per returning ID, accepting equal or smaller quantities. Only aggregate results enter scheduled logs and KV metadata. It makes no corrections to books, estimates or scores. [ADR 20](adr/20-auction-returns.md) · [Operations and sizing](../cloudflare/live/README.md#returning-auction-ids)

## What to check after several hours

1. Read [collector status](https://gathering-ledger.gathering-ledger.workers.dev/api/status). Convert millisecond timestamps to UTC and distinguish checked time from source time. Expect checks every five minutes and roughly hourly publications for Alliance 110, Horde 113 and Blackwater 116. In Cloudflare Workers Logs filter gathering-ledger for scheduled `market-collection` events since deployment. Inspect `sales` and `returns` for each house. Unchanged checks have no new batches. Check for failed, incomplete, expired or restarted intervals, CPU or memory errors, KV failures and increased publication duration. Compare source advances with the history and sales endpoints below.
2. List **key metadata only** in the live EXPIRY namespace. From the repo root with Node 24 and authenticated Wrangler, use the command below. If the inherited binding lacks a local ID, look up EXPIRY in the deployed Worker's bindings and replace `--binding EXPIRY` with `--namespace-id <actual-id>`. Never retrieve or export key values or log IDs. Scheduled logs provide a second source for aggregate results.
3. Verify keys for all three houses. The suffix in `missing-v1-<house>-<hour>` is the UTC epoch hour of the **previous** source. Compare expiration in seconds against `floor(interval.start / 1000) + 86400` from the matching sales interval. For a normal first transition from hour 499197 to 499198, expect suffix 499197. Old keys age out automatically. A same-hour replacement can overwrite a batch. Missing keys, retries and KV propagation can reduce coverage.
4. Tabulate per house the number of successful batches, hours covered, missing listings, returning listings, returning units, and return counts by delay (1, 2, 3, 4–6, 7–12, 13+ hours). Compare the share of observed returns beyond three hours with the extra cost of longer retention. Record how many earlier batches were available. Early results favor short delays. Recheck after a full day of warmup and another day of observations using scheduled logs for expired batches.
5. Report findings to the owner before changing estimation. If collection is impaired, inspect the first affected scheduled execution and compare it with the last healthy version `79ac5054-5f15-406d-a23c-690f2980ee8d`. Preserve existing bindings and expiry deadlines. Follow AGENTS.md for production changes.

```sh
./cloudflare/node_modules/.bin/wrangler kv key list --remote --config cloudflare/live/wrangler.jsonc --binding EXPIRY --prefix missing-v1-
```

**Reading the counters.** Each batch reports new removals in `missing`, earlier batches scanned in `checked`, and fresh matches in `returned`. `units` sums the quantity present on return. `byDelay` counts matches by rounded hours since first absence. Check that its sum equals `returned`. Successful first batches normally have zero checked. Count each house and interval once across metadata and logs. A failed diagnostic or absent batch is unknown. The numerator and denominator for a single hour come from different groups of listings. A returns-to-removals ratio over a window is descriptive only.

The counters include both feeds and every removal outcome. They omit item IDs, prices and original sale classifications. They cannot identify which item returned, quantify false sales, or reconstruct the Dec 11 IDs. If impact looks material, the next investigation would link matches to original classifications within the expiry window and retain only anonymous summaries. Reappearance can also affect the relist matching of other removals.

## Why we started

The owner reported 318 of an original 500 Briny Seafood Stew (274971) still active at 11s 69c on Blackwater with about three hours left on an eight-hour post. All times below are Dec 11 Eastern. Quantities are the whole price level, which can include multiple sellers.

| ET | UTC epoch hour | Units at 1169 copper | Estimated sold at that price |
|---|---:|---:|---:|
| 3:29 PM | 499172 | 500 | 0 |
| 4:29 PM | 499173 | 490 | 10 |
| 5:29 PM | 499174 | 490 across two offers | 30 |
| 6:29 PM | 499175 | 0 | 490 |
| 7:29 PM | 499176 | 0 | 0 |
| 8:29 PM | 499177 | 294 | 0 |
| 9:29 PM | 499178 | 252 | 42 |
| 10:29 PM | 499179 | 162 | 252 |
| 11:29 PM | 499180 | 0 | 162 |

The 490 sale had zero possible-expiry units. The final 252 and 162 were fully tagged as possible expiries. The resulting 986 estimated units span the entire price level. Blizzard's direct feed confirmed the absence at 7:29 and the return at 8:29. The exact upstream cause and identity across the gap remain unknown. The old collector replaced IDs at every comparison. A synthetic replay reproduced the spike. AuctionHouse.tk.gg also reported 490 estimated and zero confirmed sales, then 294 additions. Umbral Market and Forever AH showed the stock drop. Agreement among trackers sharing Blizzard data cannot validate a sale.

Reproduce with [sales intervals](https://gathering-ledger.gathering-ledger.workers.dev/api/sales?item=274971&house=116&from=499172&to=499180), [Dec 11 books](https://gathering-ledger.gathering-ledger.workers.dev/api/commodity-books?date=2026-12-11&from=499172&to=499175&items=274971), [Dec 12 books](https://gathering-ledger.gathering-ledger.workers.dev/api/commodity-books?date=2026-12-12&from=499176&to=499180&items=274971) and [exact returning offer](https://gathering-ledger.gathering-ledger.workers.dev/api/book?item=274971&house=116&from=499177&to=499177). For later checks use the same endpoints with current UTC hours, at most 24 hours per sales query. Hourly books expire after 90 days.

A scan across 1,443 commodities found a similar Blackwater Mana Well gap (279956, 407 copper, 128 disappeared at hour 499178, 82 returned across two offers at 499180). In the later sample, 28 of 118 flagged price levels returned within three hours at equal or lower quantity. The screen required at least 100 units, three consecutive observations, at least half the stock, and disappearance of the cheapest level while higher offers remained. Reposts can satisfy all these conditions.

## Verification already completed

All 17 Cloudflare tests, 18 app test files and the Wrangler dry run passed. For local replay use Node 24 and allow Miniflare to bind localhost. The simulated two-hour gap, repeated arrivals and absolute expiry are in [classifier tests](../cloudflare/test/sales-classifier.test.mjs). Local sizing was about 41 MB of private KV at observed turnover and about 82 ms combined CPU in a synthetic 22-batch replay. Live latency, peak memory and actual long-delay frequency still need observation. Keep the [Dec 14 expiry and repost review](sales-estimate-checkback.md) separate from the returning-ID counts.
