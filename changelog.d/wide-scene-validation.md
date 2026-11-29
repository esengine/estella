---
section: Changed
commits:
  - perf(scene): reduce lookups for medium-width sibling lists
---
**Scenes with groups of sibling entities validate faster.** The validator scans short numeric ID lists directly and indexes wider lists to keep their lookup cost bounded.
