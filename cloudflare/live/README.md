# Live US PvP history

A single Cloudflare Cron Trigger (`*/5 * * * *`) checks every five minutes. The `MarketCollector` Durable Object deduplicates each scheduled slot and serializes collection. The next eligible slot retries failed or interrupted work. An active collection or shared Blizzard cooldown can postpone a check. Compare the source timestamps on `/api/status` with its check times to investigate a gap. [Polling decision](../../docs/17-conditional-market-polling.md)

Each poll revalidates both Forever feeds for houses 110, 113 and 116 using the ETag or Last-Modified from the last committed house book. A 304 contributes no body. When both feeds are unchanged, the collector updates the check status and keeps the book, its source time and its KV validators. When one feed changes, the existing merge fetches the other feed's body as needed to build a complete house book. An on-demand run can reuse still-fresh feed metadata. Scheduled polling uses 72 feed calls per hour and up to 12 OAuth calls in steady state, plus occasional companion downloads, catalog refreshes and retries. All paths reserve requests against the shared 600-call rolling hourly cap and honor `Retry-After`.

The collector streams raw listings into compact arrays for one house at a time. It deduplicates by auction ID, separates item variants, and saves an anonymous price ladder with units, offer count and exact total buyout at each price. Bid-only auctions contribute to the total listed units and bid-only count. Historical records contain no individual listing IDs, player names, bids or time-left field. The chart uses minimum unit buyout in copper and buyout stock. Each UTC source hour has at most one book per house. A later publication within that hour replaces the earlier one. The oldest contributing source timestamp determines the slot and expiry.

## Storage

The live Worker has a dedicated SQLite Durable Object per UTC source day. A house upload contains 32 item-ID buckets. Chart summaries and depth are compressed separately, encrypted and written together in a single transaction. An expired or failed upload leaves the previous committed observation readable. A history query reads one bucket per house and hour, with up to seven days per request. The Pages price history modal loads one item and variant at a time and joins ranges for a 90-day view.

A separate Workers KV namespace holds one random AES-GCM key per source hour. The key expires at the start of that hour plus 90 days. SQLite recovery can retain encrypted blocks beyond live deletion. Keys are kept outside the SQLite recovery store, and reads independently enforce the hourly cutoff. A daily object deletes its contents once its last possible source hour expires. Feed validators and the separately cached item catalog in KV expire within 30 days of their oldest contributing sources. Recovery procedures must preserve these expiry boundaries. [Retention decision](../../docs/05-blizzard-api-terms.md#owner-retention-decision-2026-11-19)

The collector builds the current snapshot from the same reduced books and the Forever item catalog. It reads the exact committed version of each house and streams one bucket at a time through gzip. It preserves the previous complete snapshot if any house fails and skips publication when both the catalog and all source versions match. The `LATEST` KV binding holds one gzipped snapshot. Its expiry follows the oldest source, including catalog metadata. The Worker serves it at `/api/snapshot` with an ETag and CORS for the Pages origin. Visible Pages tabs revalidate their cached snapshot every five minutes. An open trade or profit dialog postpones that check.

## Trade score fields

Snapshots with `scoreVersion: 1` carry the inputs for the [Alliance → Neutral score](../../docs/alliance-neutral-score-spec.md). Every quote has `p5Buyout`, the unit-weighted 5th-percentile buyout ask. Alliance quotes have `priceLevels` below `0.8075 ×` the same key's Horde `p5Buyout`. Rows with a Horde price have `hordeSales: { perHour, hours, method }` for their base item over the 168 hours ending at the Horde book's source hour. `method` is `id`, `archive` or `both`. A missing `hordeSales` means sales are unknown, while `perHour: 0` means covered hours with no estimated sale. The header `hordeSales` reports covered hours per method as `[items, commodities]` and interval counts. Commodities use current ID intervals and archive intervals ending at or before the first current ID interval. Other items use ID intervals only. Rates follow the [sales estimation rules](../../docs/sales-estimation-rules.md), so they are lower bounds. The day objects sum their intervals before replying. Published collector results log the read time as `salesRead`. If the read fails, the snapshot publishes without rates. The fields are additive, so earlier Pages builds ignore them. On Dec. 11 they would have grown the 2.87 MB compressed snapshot to about 3.6 MB.

`scoreVersion: 2` adds the [spike rule](../../docs/alliance-neutral-score-spec.md) inputs to candidate rows, which have Alliance `priceLevels` and a Horde `p5Buyout`. `hordeSales.soldLevels` lists `[unitPrice, units]` sold over the same 168 hours at or above Alliance minimum ÷ 0.8075. It holds at most 24 levels, merged at their lowest price. `hordeUsual: { price, days }` is the median of the last 14 complete UTC days' median hourly Horde minimum for the row's item and variant. Each day object computes its summary once with `usualPrices(house, day)` and stores it encrypted under the day's earliest hour key. The collector keeps the combined prices in memory until the day changes, and logs `usualRead` with its time and covered days. Without usual prices, the page cannot apply that rule, but the snapshot still publishes. The header `hordeUsual` reports the day range and covered days.

## Spread persistence

The optional snapshot prefix counts profitable paired source hours over a rolling seven-day window. Counts apply to the cheapest offers under the route’s fee model. A paired hour with zero or negative profit or without both item quotes ends the item's streak. Up to two consecutive missing paired hours preserve the streak and contribute zero observations. The UI shows the time span and missing hours when a streak crosses a gap. Replacing a book within a source hour can revise the evidence for that hour. The current pair must match both house source times and both item asks. The trade table uses a four-hour source freshness window. [Polling and gap decision](../../docs/17-conditional-market-polling.md)

An additional read of the latest publication retrieves at most 512 KiB of decoded prefix, with the same expiry as the snapshot. Persisting it uses the existing snapshot write. The collector can carry forward consecutive counts from a version 1 prefix. Previously discarded streaks rebuild with new observations. A fresh installation, a recovery-tool snapshot, an unavailable prior KV read, or an oversized prefix can restart the count. Normal market prices remain available during warmup. An opted-in filter requires proof for the chosen observation count.

## Sales estimates

After the collector commits a changed house book, it compares that feed with the previous feed's listing state. Same-ID commodity decreases count as sold. A missing listing counts as sold if its time-left bucket guarantees more time than elapsed. Otherwise a commodity follows the cheapest-first [fill-order rule](../../shared/fill-order.mjs) and an item counts as expired. Under the [relist rule](../../shared/relist.mjs), units that would count as sold count as relisted when new units of the same item and variant appear at a lower price. The state holds auction IDs, items, quantities, unit asks and time-left buckets. It exists only as `listings-<house>` in `EXPIRY`, expires 24 hours after its oldest feed source, and is replaced by each newer feed. It never enters SQLite, logs or the snapshot. A missing, expired or regressed state starts over without estimating that interval. The collector result logs `started`, `estimated`, `restarted`, `expired`, `regressed`, `unchanged` or `failed` per house. A classifier failure does not block the market books. [Decision](../../docs/18-alliance-neutral-score.md)

Each interval also tags units from ambiguous branches: sales that may have expired (at, below or without a floor), repost suspects and equipment expiries that may have sold. Tags add an item field and a per-level count of sales that may have expired under `ambiguity: 1`, without changing estimate version 2. `/api/sales` reports them as `ambiguous`. [Ambiguity tags](../../docs/sales-estimation-rules.md#ambiguity-tags)

Estimates are anonymous. Each interval records its house, method, start and end source times, elapsed time per feed, and sold, expired and relisted units for each base item and unit ask. Version 2 adds relisted units. `/api/sales` marks version 1 intervals as `superseded` and reports their relists as `null`. It also records counts of new listings by first time-left bucket, bucket moves and missing listings, which verify Forever's time-left ranges. They are encrypted in the source-day object under the market books' hour key and share its 90-day expiry. `GET /api/sales?from=&to=` returns house totals and bucket counts for up to seven days of UTC epoch hours. Add `item=` for one base item's ladders and `house=` for one house. Until 2027-03-10, `POST /api/collector/backfill?from=&to=` with the ingestion token backfills up to 24 UTC epoch hours of `archive` estimates from committed commodity books. It makes no Blizzard calls. It writes only intervals that end at or before each house's first version 2 auction-ID interval and have an observed book in the previous hour. It skips equipment. The temporary estimator sells decreases below the cheapest price level that did not fall and treats other decreases as removed. Sold decreases matched by new lower-priced units count as relisted. Repeating a batch replaces the same records. [Archive estimator](../../shared/archive-sales.mjs)

## Commodity books

`GET /api/commodity-books?date=YYYY-MM-DD` streams a UTC day from the existing history objects. Optional `from` and `to` are inclusive UTC epoch hours within the date, using the same units as `/api/history`. By default the response includes the retained hours of that date through the current UTC source hour. Specify `items=13467,13755,6889` for up to 1,500 explicit base-item IDs, subject to the platform URL size limit. The response uses format `version: 1` and `dataset: "forever-us-pvp"`.

By default `selection.basis` is `current-commodity-feed`. The collector records the base item IDs seen in the commodities feed for each house in its existing `prior-*` metadata. The endpoint uses the union of the three lists, with a maximum of 4,000 IDs. Older books use this current universe. Each returned ladder is drawn from the deduplicated combined book for that hour. An explicit selection uses `requested-items` and works with the older archive before all three commodity lists are available.

```json
{
  "version": 1,
  "dataset": "forever-us-pvp",
  "date": "2026-11-30",
  "from": 498891,
  "to": 498891,
  "selection": { "basis": "requested-items", "items": [13755] },
  "observations": [
    {
      "hour": 498891,
      "house": 110,
      "source": 1796008200000,
      "version": "example-publication-version",
      "books": [[13755, [[297, 20], [310, 40]]]]
    }
  ]
}
```

An observation contains the archive’s hour, house ID, source time in Unix milliseconds, and publication version. `books` holds `[itemId, levels]` pairs, with each level `[unitAskInCopper, listedQuantity]` in price order. Prices can be fractional for whole-stack listings. An observed house-hour can have `books: []`. A missing house-hour represents a gap. Within a returned observation, an omitted selected ID has no buyout ladder for its base item. Alliance is 110, Horde is 113, and Neutral is 116.

Store the response ETag and send `If-None-Match` with the same query to revalidate it. The Worker supports Pages CORS preflight for that header and exposes `ETag` and `Retry-After`. `304` skips the price blocks. Bad dates and ranges return `400`. A default cohort exceeding the limit returns `422`. If the commodity lists are warming up or history is temporarily unavailable, `503` includes `Retry-After`. A correction can supersede a publication during streaming. If a download fails to parse, retry and retain the previous complete browser copy. An hour ages out 90 days after its UTC source hour.

The rollout uses the existing Worker, SQLite objects and KV bindings. Verify with an explicit item list against an archived date, then verify the default selection after the collector has captured all three commodity feeds. Each request reads at most one UTC date and streams one observation at a time. Reading a full three-house day can touch 2,304 compressed blocks before SQLite lookup overhead. Conditional checks read publication metadata. Track observed payload size, duration and read usage before deciding on a server response cache. [Endpoint decision](../../docs/12-commodity-books-endpoint.md) · [Cloudflare compression](https://developers.cloudflare.com/speed/optimization/content/compression/)

## Operating the collector

- With Node 24, install dependencies using `npm ci --prefix cloudflare` and deploy from the repository root with `./cloudflare/node_modules/.bin/wrangler deploy --config cloudflare/live/wrangler.jsonc --experimental-auto-create`. Preserve the `BookDay` and `LiveControl` namespaces and the existing expiry-key KV binding during deploys. Use the deployed live Worker URL for the collector.
- Set `BLIZZARD_CLIENT_ID`, `BLIZZARD_CLIENT_SECRET` and `MARKET_INGEST_TOKEN` as secrets on the live Worker. The collector uses internal bindings for storage and the shared Blizzard budget.
- Call `POST /api/collector/run` with the ingestion bearer token for an on-demand run. Add `?force=1` for a diagnostic full fetch that still uses the shared budget. Prefer that endpoint for manual collection. The [GitHub workflow](../../.github/workflows/collect-live.yml) remains a manually dispatched recovery path.
- For the local collector and diagnostics, store `{"origin":"https://gathering-ledger.gathering-ledger.workers.dev","token":"…"}` in the private, ignored file `.wow-local/private/history-service.json`. Local API calls then reserve capacity with the same hosted 600-call rolling-hour limit and share upstream backoff with the runner. A failed reservation stops the upstream call.
- `GET /api/status` reports per-house collection status. `GET /api/history` accepts an item ID, optional variant, and inclusive UTC epoch hours `from` and `to`. The Worker allows reads by the Pages origin. `GET /api/book` also accepts a house ID and a single hour. Its selected book contains total listed units, bid-only offer count and the price ladder, in that order. Each price level contains unit ask, quantity, offer count and total buyout.
- In the Cloudflare dashboard, open **Workers & Pages → gathering-ledger → Observability** and filter to scheduled invocations. Successful invocations log the collector outcome, which distinguishes unchanged checks, skipped slots, cooldowns and publications. **Settings → Trigger Events** shows cron outcomes independently of Workers Logs. [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) · [Free ingestion limits](https://developers.cloudflare.com/observability/pricing/)
- Storage depends on actual market activity. The first complete upload compressed to 1,219,209 bytes across the three markets. Repeating that size 2,160 times would use about 2.63 GB before SQLite allocation, encryption and metadata.

In a restricted WSL session, use the exact absolute path to the workspace config if Wrangler's temporary bundle directory resolves to a read-only path. Append `--dry-run` to verify the bundle and bindings locally.

## Publishing the Pages frontend

The source repository publishes its own Pages site through GitHub Actions. **Publish market tables to Pages** runs on frontend changes pushed to `main` and can be dispatched manually. It tests the app, builds the static files with `tools/build-pages.mjs` and deploys just that artifact. Market snapshots update in Cloudflare independently of website deployments. [Pages workflow](../../.github/workflows/deploy-pages.yml), [public site](https://rdgbeatty.github.io/steamwheedle-cartel-ledger/)

## Verifying changes

Run `npm test --prefix cloudflare` with Node 24. For a growth replay, run `REPLAY_AUCTIONS=500000 node --test cloudflare/test/collector.test.mjs`. It uses synthetic feeds and temporary local storage to exercise OAuth, both feed types, history writes, gzip publication, conditional revalidation and preservation of the previous snapshot after invalid input. The hosted verification is an authenticated manual run followed by reads of the public status, snapshot and history. Watch for a later attempted pull to verify cron has fired. Cron changes can take up to 15 minutes to propagate. [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

For the polling rollout, publish Pages first so both spread prefix versions can be read during the Worker deploy. Confirm Workers Free before deploying. Check two scheduled invocations around a source change and verify that an unchanged check leaves the snapshot ETag and archive hour intact. For rollback, restore the prior Worker schedule and version. The previous Worker can restart spread counts from its next publication if the latest snapshot uses version 2.
