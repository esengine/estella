---
internal: The water query moved between SDK folders; esengine/gameplay exports the same names, and nothing a project calls or sees changes.
commits:
  - "refactor(sdk): the water query a swimmer reads lives in runtime/ - it sat in physics3d/, so the water module reached into an optional subsystem's solver for a hook that depends on nothing"
---
