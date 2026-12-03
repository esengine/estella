---
section: Changed
commits:
  - perf(terrain): reduce allocation when recycling atlas pages
---
**Full terrain and planet atlases recycle pages with less CPU work.** The eviction scan keeps the same oldest-page ordering without creating a key/value pair for every resident page.
