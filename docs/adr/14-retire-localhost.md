# Retire the localhost interface

**Owner decision.** Remove the obsolete localhost trading server and use GitHub Pages as the trading interface. Defer recreating the AHledger sales-estimate integration until it is needed. [Pages runbook](../../cloudflare/live/README.md#publishing-the-pages-frontend)

**AI decision.** Build and test the Pages artifact with synthetic market responses. Keep the independent neutral-house CLI, storage analysis and collector recovery entry points. [Pages UI tests](../../test/ui.test.mjs) · [Collector recovery](10-collector-recovery.md)
