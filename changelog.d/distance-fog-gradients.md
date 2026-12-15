---
section: Fixed
commits:
  - fix(render): preserve distance fog gradients far from the world origin
---
**Distance fog stays smooth far from the world origin.** Moving a camera and the landscape together could create a sharp vertical band of mist. The shader now measures the path to the surface directly, preserving short offsets even at large coordinates.
