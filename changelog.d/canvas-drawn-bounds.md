---
section: Fixed
commits:
  - fix(ui): outline canvas nodes with their drawn bounds
---
**Selection and preview framing follow the drawn corners of Canvas controls.** Tilted, sheared and mirrored controls use the composed transform that the renderer uses to draw them.
