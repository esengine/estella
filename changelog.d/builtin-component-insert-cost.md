---
section: Changed
commits:
  - perf(ecs): reuse validated fields during builtin inserts
---
**Bulk edits to built-in components spend less time preparing writes.** The engine reuses the fields it validated to fill defaults and skips type classification for matching primitive fields. In a headless browser benchmark that updates all 400 controls, the median cost of writing the components and solving layout fell from 4.52 ms to 3.99 ms per update.
