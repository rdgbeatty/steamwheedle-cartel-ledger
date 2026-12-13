# ADR 05 — Retain anonymous auction history

## Owner retention decision (2026-11-16)

The owner approved retaining processed public auction-price statistics beyond 30 days, initially daily minimum, maximum and mean per item and market. The 30-day limit still applies to raw Blizzard responses and other API data outside the approved exceptions, including copies. Player-specific data remains outside both exceptions.

## Owner retention decision (2026-12-10)

The owner approved retaining anonymous hourly sales estimates per item and market for the same rolling 90 days as market books. These include sold and expired units by price level. The estimates may be calculated by comparing consecutive feeds. Auction IDs and time-left values used in the comparison are kept until the next feed is processed, for up to 24 hours. On Dec. 12 the owner authorized [missing IDs and quantities](20-auction-returns.md) for up to 24 hours from last observation to detect returning listings. No copy may be kept for more than 30 days. Player-specific data remains excluded. [Score spec](../alliance-neutral-score-spec.md)

## Owner retention decision (2026-11-19)

The owner approved a rolling **90 days of anonymous market books**, including price levels, quantities, offer counts and hourly price and stock history. The owner accepts the interpretation risk for both retention decisions. Blizzard's terms specify a 30-day TTL and give no express auction-history exception. Required deletion applies to all controlled copies, including on termination. [Blizzard Developer API Terms of Use](https://www.blizzard.com/en-us/legal/a2989b50-5f16-43b1-abec-2ae17cc09dd6/blizzard-developer-api-terms-of-use), [Blizzard data-protection FAQ](https://us.forums.blizzard.com/en/blizzard/t/data-protection-notice-and-faq/609/2), [project constraints](../../AGENTS.md), [expiry implementation](../../cloudflare/live/README.md#storage)
