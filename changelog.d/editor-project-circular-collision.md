---
section: Fixed
commits:
  - fix(editor): project circular collision outlines on their world plane
---
**Circular collision outlines follow the plane of the shape.** Tilted views show the projected circle for tile previews and collider gizmos. If the camera's near plane cuts the outline, the viewport draws the visible part.
