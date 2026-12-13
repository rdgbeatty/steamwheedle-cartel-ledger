# ADR 13 — Show hourly book depth in Pages

**Owner decision.** Add Book depth to the item-history dialog on GitHub Pages before building Shortage Watch. Pages is the production interface. The localhost interface has served its bootstrap purpose and may remain available for testing. Removing it requires separate owner approval. [Subsequent retirement decision](14-retire-localhost.md)

**AI decision.** Fetch one base item per requested UTC day from the existing commodity-books API. Keep all three houses in the response so switching houses and inspecting hours use the data already loaded. Plot listed quantities by price band, show exact price levels and their changes from the previous observed book, and distinguish missing hours from observed empty books. Load adjacent dates when requested and keep a bounded in-memory cache of complete responses with ETags. [Endpoint contract](../../cloudflare/live/README.md#commodity-books)
