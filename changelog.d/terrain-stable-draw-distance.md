---
section: Fixed
commits:
  - fix(terrain): keep unbounded terrain coverage independent of detail range
---
**Unbounded terrain keeps more detail near the camera on small atlases.** The authored draw distance determines coverage and the root grid. Fitting the detail range no longer spends pages on branches wholly outside that distance.
