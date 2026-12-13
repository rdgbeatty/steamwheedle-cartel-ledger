# Cycle Finder proposal

**Status.** The manual Cycle Finder shipped. See [ADR 15](adr/15-cycle-finder.md) for the implemented defaults and test workflow.

**Owner decision.** Explore commodity price cycles through a manual period slider inspired by the exoplanet transit search in EVE Online’s Project Discovery. This is a separate first experiment from the event detector in the [Shortage Watch briefing](shortage-watch-briefing.md).

**AI decision (proposed).** Add **Cycle Finder** beside **Book depth** in the Pages item-history dialog. The views, defaults, and validation workflow below are proposals for the first implementation.

## What the user should be able to discover

Open a commodity’s history, select an auction house, and drag a slider labeled **“What if this repeats every ___ hours?”** At 36 hours, the tool divides the selected history into consecutive 36-hour stretches and overlays them. If the ask repeatedly spikes around hour 10 and falls back by hour 14, those features line up. A skipped spike, a gradual shift in timing, or a pattern that stopped last week should also be visible.

This is *phase folding*. Choose a fixed starting hour for the selected history. For each observation, its horizontal position is `(source hour − starting hour) modulo trial period`. Keep the starting hour fixed while the user drags. The user can explore periods before deciding what constitutes a shortage or spike.

## Proposed first release

Work with one base commodity and one house at a time. Use a trial-period slider with one-hour steps and display the selected value in hours.

| View | Behavior |
|---|---|
| Original timeline | Show the selected history in chronological order. Draw cycle boundaries as the slider moves. Selecting an observation opens the corresponding item, house, date, and hour in Book depth. |
| Folded price curves | Draw each cycle as a faint trace and the median at each phase as a heavier line. Default to the unit ask at which cumulative listed quantity reaches 20 units, counting from the cheapest ask upward. Let the user change the quantity or choose the cheapest ask. Show prices in game currency so the size of a spike is readable. |
| Cycle heatmap | Put one cycle on each row, oldest first, with hours into the trial period across the columns. Use the same color scale across rows. A vertical stripe shows alignment. A diagonal stripe shows drift. A stripe that disappears in recent rows shows when the pattern stopped appearing. Label rows with their start dates and times so the user can inspect individual episodes. |
| Affordable stock | Let the user switch the heatmap to units listed below a chosen unit price. Hold that price fixed while the period changes. This exposes whether cheap stock drains before the spike and whether its return follows a more regular schedule. |

Distinguish three cases throughout. A missing house-hour is unknown. An observed empty book has zero listed buyout units and no ask. A book with 12 buyout units has a cheapest ask but cannot supply a 20th-unit ask. Show how many cycles contributed to each phase of the median, especially where a cycle is partial.

## Test a pattern on later dates

Add **Test on later dates** so the user can reserve the newest stretch of history before tuning. On the earlier data, the user picks a trial period, marks the phase window where a spike is expected, and chooses a price threshold. Lock those choices and the starting hour before revealing the reserved cycles.

Report counts the user can inspect. For example, “Of five later cycles with complete coverage, three crossed 25s inside your window. One crossed 25s only outside it. One stayed below 25s.” List cycles with incomplete coverage separately. Make it easy to compare half and double the selected period. A daily spike can also produce a convincing 48-hour fold.

## First replay

Start with **Alliance Raw Winter Squid (#13755)**. On Nov. 28, 2026, sub-10s stock fell from 2,368 to 972 to 201 to zero. On Nov. 30, it grew from 1,837 to 2,890 in the observation before disappearing. Sub-10s listings returned after five hours in the first episode and fifteen in the second. These two spikes had different lead-ins and recoveries. Whether either belongs to a repeating cycle is an open question. [Shortage Watch briefing](shortage-watch-briefing.md)

Use **Alliance Icecap (#13467)** to check that a brief spike stays visible, then try a liquid comparison item selected without first looking for a spike. For a deterministic interaction check, use synthetic hourly prices with a spike every 30 hours and one skipped spike. At a 24-hour fold the peaks should drift. At 30 hours they should align, with the skipped cycle still visible as its own row.

## Data path and scope

Use the existing date-scoped `/api/commodity-books` endpoint with an explicit item ID. Load the requested dates progressively, keep the returned houses available for switching, and compute the fold in the browser. Once a range is loaded, dragging the slider should make **zero network requests**. Use source observation hours, honor corrected publications, and expire browser copies at the existing 90-day source-hour boundary. The proposal uses the current Pages and Workers Free architecture and requires no additional Blizzard collection. [Endpoint contract](../cloudflare/live/README.md#commodity-books) · [Book depth decision](adr/13-book-depth.md)

The first milestone is complete when a user can find the planted 30-hour rhythm, see the skipped cycle, and follow a real Squid heatmap cell through to the hourly ladder that produced it. Market-wide scanning can follow once manual use shows which patterns are worth surfacing.
