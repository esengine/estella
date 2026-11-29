---
section: Fixed
commits:
  - fix(world): require complete triangle lists for far proxies
  - fix(editor): use shared triangle counts in the HLOD panel
---
**Play, export and the HLOD panel handle incomplete triangle lists consistently.** A mesh with trailing indices is skipped during proxy generation and reported as unavailable in HLOD. If simplification produces an empty or incomplete result, the proxy keeps the merged geometry.
