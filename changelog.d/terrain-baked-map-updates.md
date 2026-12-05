---
section: Fixed
commits:
  - fix(terrain): refresh baked surfaces after texture uploads
---
**Baked terrain follows colour-map and occlusion-map uploads.** Updating pixels through the engine refreshes the affected pages even if the terrain keeps the same texture handle.
