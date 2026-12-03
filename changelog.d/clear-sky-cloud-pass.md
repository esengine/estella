---
section: Changed
commits:
  - perf(render): skip cloud work in clear skies
---
**Clear skies skip the cloud pass and panorama baking.** The atmosphere still draws at full resolution. When cloud coverage returns, the cloud pass resumes and any stale panorama is filled again before it is used.
