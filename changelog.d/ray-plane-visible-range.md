---
section: Fixed
commits:
  - fix(viewport): keep drag and placement points within the camera ray
  - fix(picking): intersect shallow planes within the requested ray range
---
**Viewport drags and drops respect the camera’s visible depth.** Screen rays retain shallow intersections and use the camera’s near and far limits for editor placement. When the grid cannot be reached, a drop can land on the plane through the view’s focus.
