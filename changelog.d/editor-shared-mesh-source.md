---
section: Fixed
commits:
  - fix(editor): share mesh reads and refresh asset summaries
---
**Mesh details, morph labels, viewport overlays, and HLOD share concurrent reads.** Mesh summaries resolve asset IDs and filenames with special characters through the same project path. A rewritten mesh updates the selected asset's details, and a late read from an old project cannot replace the current morph labels.
