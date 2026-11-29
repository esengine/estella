---
section: Changed
commits:
  - perf(ui): find nested deferred pages within the opened page
---
**Opening a UI page only searches its own hierarchy for nested pages.** Large collections of unrelated deferred pages no longer add work to each open.
