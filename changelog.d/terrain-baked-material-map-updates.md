---
section: Fixed
commits:
  - fix(terrain): refresh baked material maps after texture updates
---
**Baked terrain follows updates to material-bound maps.** A colour or occlusion map attached to a terrain material refreshes the affected virtual texture pages when its pixels or sampling settings change.
