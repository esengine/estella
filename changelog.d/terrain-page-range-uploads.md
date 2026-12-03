---
section: Changed
commits:
  - perf(terrain): batch terrain atlas height range uploads
---
**Terrain pages share a single atlas upload for their common height range.** Pages encoded with a different range update their own slot, including after edits and device recovery.
