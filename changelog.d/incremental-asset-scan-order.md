---
section: Changed
commits:
  - perf(assets): reuse index order during incremental saves
---
**Saving an asset does less indexing work in large projects.** Incremental scans keep the order of existing entries and use the changed paths to find which dependencies to refresh.
