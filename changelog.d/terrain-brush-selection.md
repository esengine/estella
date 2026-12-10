---
section: Fixed
commits:
  - fix(terrain): clip brush previews to paint selections
  - fix(editor): match terrain brush previews to paint selections
---
**Terrain paint previews respect the selection and inverse selection.** The viewport shows the part of the brush that can change the ground, and hides the brush when a required selection is missing.
