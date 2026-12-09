---
section: Fixed
commits:
  - fix(render): retain far silhouettes before perspective depth rounds away
---
**Distant geometry stays visible across wider perspective camera ranges.** Compatible views switch to logarithmic depth earlier, so rounding near the far plane is less likely to erase slopes or lose their occlusion ordering.
