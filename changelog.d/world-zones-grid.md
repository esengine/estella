---
section: Changed
commits:
  - "perf(worldgen): a place asks the zones near it and not every zone"
---
**A generated world with thousands of zones plans as quickly as one with a few.** Every plant and stone was measured against every zone; zones are now looked up by place: 1 microsecond a place instead of 241 with 5,000 zones. Worlds of up to sixteen zones are planned as before.
