---
section: Fixed
commits:
  - fix(export): carry solvers for physics added by prefab instances
---
**Keep prefab instance physics in exported games.** Exporters include the required 2D or 3D solver when an instance adds a body or collider, including on an added child. They also recognize tile collision enabled through a prefab override.
