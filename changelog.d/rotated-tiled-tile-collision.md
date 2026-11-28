---
section: Fixed
commits:
  - fix(tilemap): honor rotations in Tiled tile collision shapes
---
**Imported Tiled tile colliders honor the collision object's rotation.** Rotated rectangles and polygons keep their authored outline, and ellipse colliders keep their rotated center. Collision previews and Play use the same geometry.
