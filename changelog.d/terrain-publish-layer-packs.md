---
section: Fixed
commits:
  - fix(terrain): retain ground materials until replacement layers are ready
---
**Terrain keeps its previous material while replacement layers are unavailable.** A missing image or refused texture allocation leaves the last working material visible until the new layer set is ready.
