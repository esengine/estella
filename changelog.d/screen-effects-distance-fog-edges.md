---
section: Fixed
commits:
  - fix(render): keep per-sample distance fog through screen effects
---
**Screen effects retain the correct fog at antialiased WebGL edges.** Each camera applies distance fog before resolving overlapping surface samples, then sends its colour to the screen stack.
