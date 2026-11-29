---
section: Fixed
commits:
  - fix(runtime): refresh hashless streamed worlds after manifest updates
---
**Revisiting a streamed world loads its current cell layout.** Games with older asset manifests refresh the world layout after a content update even when the file path stays the same and the manifest has no hashes or revision.
