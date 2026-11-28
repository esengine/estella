---
section: Changed
commits:
  - perf(editor): skip unused HLOD proxy signatures during refresh
---
**The HLOD panel refreshes faster for scenes with unbuilt clusters.** The editor fingerprints cluster documents only when it needs to check an existing proxy for changes.
