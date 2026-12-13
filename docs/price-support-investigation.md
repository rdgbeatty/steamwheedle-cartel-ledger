# Does demand support the asking price?

Research, Dec 12, 2026. No change to the [approved score](adr/18-alliance-neutral-score.md) or [sales rules](sales-estimation-rules.md).

**Owner direction.** Keep high-volume markets attractive even when well supplied. Highlight unusually little competition for the volume. Distinguish an unsupported price jump, a rise with repeat buying, and a persistently expensive market with little demand.

## Historical check

I sampled 157 base item IDs across both factions using the [daily commodity books](adr/12-commodity-books-endpoint.md) for Dec 3–9 UTC. At 05, 13 and 21 UTC I required a nonempty book in every hour from 48 hours before through 8 hours after the observation. This yielded 2,901 observations across 296 item and house pairs. The availability requirement favors liquid markets and excludes stockouts. This was a market test without a cross-house profit filter.

For each observation I fixed a target at 90% of the current minimum. I counted how many of the 16 hourly intervals ending at that observation had any [archive-estimated sales](../shared/archive-sales.mjs) at or above that price. I then checked two outcomes independently over the next eight hours. Did at least two intervals show estimated sales at or above target? Did at least four hourly minimums stay at or above target?

| Prior intervals with activity | Observations | Repeat activity | Price held |
|---|---:|---:|---:|
| **Ask ≥1.5× prior baseline** | | | |
| 0–1 | 89 | 13 (15%) | 12 (13%) |
| 2–3 | 35 | 14 (40%) | 10 (29%) |
| 4+ | 15 | 11 (73%) | 7 (47%) |
| **Ask ≥1.2× prior baseline, including the above** | | | |
| 0–1 | 166 | 51 (31%) | 57 (34%) |
| 2–3 | 97 | 55 (57%) | 45 (46%) |
| 4+ | 120 | 91 (76%) | 75 (63%) |

Baseline was the upper median of the preceding 48 hourly minimums, excluding the current observation. This short comparison differs from the production 14-day rule. The strongest 1.5× group includes only 12 distinct item and house pairs. The windows share history. Both predictors and outcomes can mistake expiries for sales. Repeated activity supports an exit at a price, without proving a particular order would fill or that the new price will last.

## Supply relative to demand

I estimated eight-hour volume at the same target as half the prior 16-hour total. Among observations with at least 1,000 units of that volume, I compared units listed within 5% above the current minimum (including the minimum) with that volume.

| Nearby stock / eight-hour volume | Observations | Repeat activity | Price held |
|---|---:|---:|---:|
| Below 0.25 | 787 | 772 (98%) | 737 (94%) |
| 0.25 to below 1 | 585 | 560 (96%) | 540 (92%) |
| 1 or higher | 115 | 107 (93%) | 102 (89%) |

Even heavy supply often accompanies strong demand. These are descriptive groups. The band includes offers priced above the target and says nothing about queue position. Show absolute volume and nearby stock side by side. Use a low ratio as a discovery filter only when volume itself is high. An empty book needs an independently supported target. Missing depth or unknown demand cannot establish low competition.

## Check with tagged estimates

For seven items on both factions I also looked at the Dec 12 13 UTC minimum, using that exact ask as the threshold. I compared the prior 16 hourly ID intervals ending then with the next eight. Here are three examples. The last columns exclude possible expiries at the price level as a sensitivity check. Remaining units can still include cancellations.

| Market | Prior 16h units after exclusion | Following 8h units before exclusion | Following 8h units after exclusion |
|---|---:|---:|---:|
| Horde Thorium Ore | 9,645 | 9,219 | 5,802 |
| Alliance Runecloth | 19,635 | 18,200 | 12,467 |
| Horde Searing Gourd | 0 | 287 | 0 |

An elevated price alone would miss the Gourd problem. Show when demand depends on ambiguous removals even at ordinary prices. Keep untagged intervals separate. Repost suspects are item-level and cannot safely be subtracted from a specific price. See the [planned longer check](sales-estimate-checkback.md).

## Interpretation

**AI recommendation.** Test a separate evidence view before changing defaults. Compare the current ask, usual price, frequency of sales near the proposed exit, units and coverage. A high ask with repeated support deserves consideration above the usual price. A weakly supported ask warrants checking lower prices even when it matches the usual price. Distinguish sparse data from observed inactivity. Test several price levels with the volume supported at each, and apply the trader's drop once. The 90% threshold above was for research only.

For direct resale, measure Alliance demand and keep neutral purchase depth. For the reverse route, validate the Horde resale price before computing the profit split, then show [neutral counterparty activity](neutral-route-activity.md) separately. Avoid inferring variant demand from base-item sales. Preserve current rankings for comparison. Validate on more tagged intervals and measure publication cost before adopting thresholds.

<details><summary>Sample IDs for replication</summary>

[6889,14047,10620,13467,13755,275893,247240,2589,2592,4306,4338,14256,2770,2771,2772,2775,2776,3858,7911,2835,2836,2838,7912,12365,2840,2841,2842,3575,3576,3859,3860,12359,12360,2318,2319,4234,4304,8170,15416,15417,15419,2447,765,2449,785,2450,2452,2453,3355,3356,3357,3358,3818,3819,3820,3821,4625,8831,8836,8838,8839,8845,8846,13463,13464,13465,13466,13468,6358,6359,13422,13754,13756,13757,13758,13759,13760,13888,13889,13893,7067,7068,7069,7070,7075,7076,7077,7078,7079,7080,7081,7082,11176,16204,16203,14344,10940,11083,11137,11185,11184,11186,11188,11189,11190,11191,11192,11193,11194,12363,12364,12800,12799,7910,7909,1529,1705,1206,1210,818,774,13444,13446,13452,13457,13458,13459,13461,13442,13443,13445,13447,13454,13455,13456,13462,5634,3825,2459,3387,9030,9172,9264,9206,8925,3371,3372,18256,8153,8150,12037,12203,12204,12205,12206,12207,12208]

</details>
