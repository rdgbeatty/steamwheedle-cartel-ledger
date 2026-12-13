# ADR 06 — Put market tables first

## Owner decision

Prioritize market tables over setup and detail panels. Put **Collect now** next to **Last collection**, group per-house timing there, and keep that panel open when the last collection is over four hours old. Provide a separate data browser without trade analysis and category checkboxes for multi-select. Display opportunity scores with up to three significant digits. On 2026-11-30 the owner asked to replace the price-gap columns on **Alliance → Neutral** with margin and group each market's stock and price as on **Neutral → Alliance**.

## AI decision

Use a separate setup tab and shared table controls. Apply the four-hour rule to source publications too, so a check of unchanged data keeps stale prices visible. Filter and sort the saved snapshot before paginating so users can browse without extra market requests. [Local interface](../../README.md#data-browser-and-category-filters)
