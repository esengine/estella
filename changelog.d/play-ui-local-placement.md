---
section: Fixed
commits:
  - fix(viewport): place play UI on its parent layout plane
  - fix(ui): resolve absolute insets in layout units
---
**Absolute UI stays under the pointer when dragged in Play.** The editor follows the parent layout plane on tilted and scaled Canvases. Percentage insets use layout dimensions, and axis locks and snapping apply in the parent’s layout coordinates.
