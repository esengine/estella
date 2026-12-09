---
section: Fixed
commits:
  - fix(terrain): keep orthographic planet detail tied to zoom
---
**Planets preserve surface detail as an orthographic camera moves along its viewing axis.** The view's zoom determines the level of detail, with the visible side of the planet selected from the camera's direction.
