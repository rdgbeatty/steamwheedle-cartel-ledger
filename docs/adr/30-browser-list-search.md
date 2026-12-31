# ADR 30 — Search the Data browser by exact item names

**Owner decision (Dec 31, 2026).** Add a Search by list option to the Data browser. Accept one exact item name per line so a single lookup excludes partial matches and a saved list can be checked together.

**AI decision.** Compare whole names without regard to capitalization, ignoring blank lines, surrounding whitespace and repeated names. Apply the [existing filters](../../README.md#data-browser-and-category-filters) to every matching variant before pagination. Keep the regular search separate. Let the user explicitly save one list of typed names in the browser so they can reuse it after a reload or restore it after a one-off search. The list stays on the device and contains no market snapshots.
