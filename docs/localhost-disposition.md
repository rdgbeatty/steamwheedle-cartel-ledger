# Localhost interface decision brief

## Current decision

**Owner decision, December 2, 2026.** GitHub Pages is the production interface. The localhost page was for bootstrapping. Keep it available where it helps with testing, build new user-facing features for Pages, and get approval before removing the localhost interface.

**Recommendation.** Retire the localhost trading page after approval and use a built Pages artifact with fixture responses for browser tests. Keep the command-line and collector tooling that has a purpose independent of the old page. The localhost page has no separate hosting bill. Retirement would reduce the number of application paths and credential workflows the project maintains.

## What retirement would affect

| Area | Impact |
| --- | --- |
| Local launch and HTTP routes | `npm start` and `npm run dev` start `src/start.mjs`, which serves the legacy app through `src/server.mjs`. Retiring that server would remove its credential setup, demo, manual collection and cancellation, neutral-house inspection, and same-origin history and spread routes. |
| Local-only market data | The localhost Alliance → Neutral view can read AHledger sales estimates. Pages ranks by listed-stock proxies. Removing the local UI would remove access to that estimates view unless it were replaced explicitly. |
| Tests | Several tests exercise the local HTTP listener and local UI behaviors. A static preview of the Pages build with intercepted Worker responses can cover hosted rendering without relying on the legacy server. Local-only tests can be retired alongside the behaviors they cover. |
| Shared code | Pages copies browser assets from `src/site-assets.mjs`. Cloudflare imports shared collector code from `src/`, and the manual GitHub Actions recovery workflow runs `src/collect-history.mjs`. Retiring localhost does not by itself retire these modules. |
| Operator tools and files | The neutral-house CLI, storage analysis tooling, and manual collector recovery are separate entry points. Determine which operator tools are still used before removing any dependencies. Ignored `.wow-local/` files can contain credentials and operator configuration. Deleting those files is a separate decision. |

[Local routes](../src/server.mjs) · [Pages build](../tools/build-pages.mjs) · [Cloudflare collector](../cloudflare/live/collector.mjs) · [Manual collector recovery workflow](../.github/workflows/collect-live.yml)

## If approved

1. Verify the Pages build and fixture-based browser tests can run without the legacy server. Confirm which local-only diagnostics and AHledger functionality still matter.
2. Remove the localhost launch and web routes, along with their UI controls and tests. Keep the Pages asset build, automated collection, and manual recovery working through their existing entry points.
3. Run the repository and Worker tests and check the deployed Pages app. Update the README and keep any approved CLI workflows documented.
