---
section: Changed
commits:
  - perf(assets): reuse parsed Spine atlas dependencies on repeat scans
---
**Projects with many Spine atlases scan faster on repeat opens and builds.** The asset scanner reuses page names from unchanged atlases and resolves them against the current project files each time.
