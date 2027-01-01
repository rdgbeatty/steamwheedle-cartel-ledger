# ADR 32 — Save multiple named lists in the Data browser

**Owner decision (Dec 31, 2026).** Let users save multiple lists for the Data browser’s [exact-name search](30-browser-list-search.md).

**AI decision.** Keep [named lists](../../README.md#data-browser-and-category-filters) in the same browser. Read an existing single list as “My list” and keep the original until the new collection is successfully saved or the user confirms deletion. Reject duplicate names regardless of capitalization to avoid accidental replacement. Store only list names and the text the user chooses to save. Keep drafts in memory so switching lists preserves unsaved work without changing the saved copy.
