---
section: Fixed
commits:
  - fix(editor): omit engine-managed values from new post effects
  - fix(render): keep sky fog distance independent of volume weights
---
**Adding or blending Height Fog now uses the project's current sky fog distance.** The inspector saves the effect parameters you can edit, and the renderer derives the sky sampling distance from project units even for scenes with an older saved value.
