---
section: Fixed
commits:
  - fix(editor): share tile layer snapshots across viewport overlays
---
**Tile counts, selection bounds and collision previews read the same tile layer snapshot.** When the editor falls back to reading serialized chunks, the overlays still agree. Showing them together also avoids reading edited chunks twice.
