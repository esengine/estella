---
section: Fixed
commits:
  - fix(terrain): keep height ranges with their displayed pages
---
**Terrain height edits preserve the visible relief while pages rebuild.** Materials that use a shared height range keep their previous atlas and its matching decoder until the replacement pages for the current view are ready.
