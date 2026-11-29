---
section: Fixed
commits:
  - fix(scene): share prefab root attachment order with the editor
  - fix(editor): save prefab root attachment order
---
**Scene objects attached to prefab roots keep their saved order.** The editor writes the order of scene-owned children, and the editor and runtime both restore those links when loading the prefab.
