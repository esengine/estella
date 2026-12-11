---
section: Fixed
commits:
  - fix(terrain): retain the planet surface while edge uploads retry
---
**Planet terrain keeps its previous surface while new edge data uploads.** If an upload is rejected during a level-of-detail change, the renderer holds the last complete terrain, including its edge shading and morph settings, until the update can be retried.
