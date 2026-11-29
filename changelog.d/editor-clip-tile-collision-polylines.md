---
section: Fixed
commits:
  - fix(editor): retain visible collision edges across the near plane
---
**Collision outlines remain visible as the camera approaches them.** Tile previews and collider gizmos clip individual edges at the near plane. Rectangles and polygons now keep the parts in view as the camera moves through them.
