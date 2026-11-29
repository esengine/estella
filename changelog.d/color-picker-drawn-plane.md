---
section: Fixed
commits:
  - fix(ui): sample the color picker on its drawn plane
---
**The color picker follows its saturation and value plane in perspective.** Clicking or dragging on a tilted Canvas updates the color and cursor at the drawn position. A pointer beyond the camera's clipping depth leaves the color intact.
