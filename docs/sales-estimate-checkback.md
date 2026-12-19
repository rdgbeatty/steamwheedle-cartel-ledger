# Sales estimate check-back

**[Dec 19 review](trade-validation-review.md#sales-estimate-check-back).** Tagged intervals, both backtests and the wowfah comparison were reviewed. Forever AH returned HTTP 503. No sales rules changed.

## Original brief

The classifier began tagging ambiguous branches with the 19:00 UTC interval on Dec. 11, 2026. The owner asked to revisit the estimates once data exists. Any change to the fill-order rule needs the owner's approval: the rule is owner-confirmed. [Sales estimation rules](sales-estimation-rules.md) · [Ambiguity tags](sales-estimation-rules.md#ambiguity-tags) · [ADR 18](adr/18-alliance-neutral-score.md)

## Why

A backtest on Dec. 11 found that Searing Gourd's Horde "sales" were mostly 2-hour posts expiring at 3g. A 3g listing stayed whole beside them, so the fill-order rule counted each expiry as sold. That made Searing Gourd the top trade. Small Egg's ID estimate was 13,774 a day, against 7,437 from wowfah and 8,495 from forever-ah. Both sites count only listings that vanish with at least 2 hours left. The tags show how much of each sold count may really be expiries.

## Checks

1. **Size of each tag.** For Horde house 113, sum sold units and each tag over the tagged hours for the whole house, Small Egg (6889), Searing Gourd (275893), Runecloth (14047), Thorium Ore (10620), Icecap (13467) and Raw Winter Squid (13755). Read `/api/sales` in 24-hour chunks. Longer ranges can exceed the Worker's CPU limit with error 1102. Report the share of sold units under each tag.
2. **Compare with the outside sites.** For the same items, compare our sold units per day with wowfah's "Est. sold, 24h" and forever-ah's `sold_per_day`. Also compare sold units minus `soldMaybeExpired*`. If the difference lands near the sites, the at-floor and no-floor branches explain the gap. Partial fills and the relist rule are the other known differences.
3. **Repeat the backtests.**
   - Searing Gourd: check whether its 3g batches now land in `soldMaybeExpiredAtFloor`. Recompute its score without those units.
   - Small Egg: rebuild the 13:00 UTC Dec. 11 row and compare it with the owner's realised 10–15g run.
   - Method: rebuild the row at an hour from `/api/book` (houses 110, 113 and 116), `/api/sales` for the prior 168 hours and `/api/history` for the 14-day usual price. Score it with `shared/trade-score.mjs`. Then read the following 8 hours of books and sales. The Dec. 11 script was a scratch file. Add it as a tool if it is needed again.
4. **Repost suspects.** Check whether `repostSuspect` is large for items with repeat sellers. If so, consider extending the relist rule to same-price reposts.
5. **Equipment.** Check `expiredMaybeSold` for equipment. A large share would mean item sales are undercounted.

## Decisions to bring to the owner

- The rule for sales that may have expired:
  - Count only listings that could not have expired, as the outside sites do, plus partial fills.
  - Count a sale only when the floor is strictly cheaper.
  - Use Forever's order among same-priced listings, if partial fills reveal it.
- Whether the sales-at-price spike rule should exclude units that may have expired. Each price level already records them.
- Whether `repostSuspect` units should move to relisted.

The Dec 19 review includes the full seven-day ID comparison for Small Egg and Runecloth.
