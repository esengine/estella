---
section: Fixed
commits:
  - fix(render): render local-light volumetric fog in orthographic views
---
**Local-light volumetric fog works with orthographic cameras.** The effect starts at the camera plane, leaves surfaces behind it unaltered, and reprojects previous lighting as the camera moves.
