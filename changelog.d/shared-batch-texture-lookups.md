---
section: Changed
commits:
  - perf(render): reuse sprite and UI texture lookups within a collect
---
**Sprite and UI batches resolve shared textures less often.** Each render collect reuses the GPU texture, dimensions and slice borders for repeated handles, and both render paths apply the same material fallback.
