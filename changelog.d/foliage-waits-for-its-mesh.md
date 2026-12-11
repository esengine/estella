---
section: Fixed
commits:
  - "fix(foliage): a field whose plant mesh cannot be read grows nothing until it can - it grew grass drawn with the plant's material instead, a square of pale blades where flowers were meant to stand, and stayed so after the mesh came back"
---
**A Foliage whose mesh cannot be read waits for it instead of growing grass.** When a plant mesh's geometry could not be read
(a handle let go while an asset reloaded, or not loaded yet) the field grew grass drawn with the plant's material, which showed
as squares of pale blades, and kept them after the mesh was back. It now grows nothing until the mesh can be read, asks
again, and grows the plants then.
