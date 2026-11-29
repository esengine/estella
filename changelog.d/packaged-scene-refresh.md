---
section: Fixed
commits:
  - fix(runtime): refresh hashless packaged scenes after content changes
---
**Packaged games load the current entry scene after a content update.** On startup or when returning to a scene, projects with older asset manifests now read the active scene even when its path stayed the same and its content hash is missing.
