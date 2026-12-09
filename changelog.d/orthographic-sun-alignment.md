---
section: Fixed
commits:
  - fix(render): stabilize orthographic shafts near sun alignment
---
**Light shafts stay stable as the sun crosses an orthographic camera's view axis.** Their screen-space sampling distance now shrinks toward alignment, preventing sudden bright bands along silhouettes.
