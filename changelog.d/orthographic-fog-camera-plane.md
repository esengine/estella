---
section: Fixed
commits:
  - fix(render): keep orthographic fog in front of the camera
---
**Orthographic fog starts at the camera plane.** Distance fog and height fog no longer wash out objects drawn behind that plane. Volumetric light also preserves the fog on neighboring objects in front of the camera.
