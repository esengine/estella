---
section: Added
commits:
  - "feat(surface): ask what a touched point is made of, and play the sound it makes"
---
**Ask what a point of the world is made of, and play the sound it makes.** A physical material file (`.esphysmat`) now also carries a `surface` name (`grass`, `metal`) and a `footstep` and an `impact` sound event. `SurfaceMaterial` says what an entity is made of; a terrain's painted layers answer for the ground. `groundSurfaceAt(app, x, y, z, hit)` gives the material for a ray hit or a foot, the same way in 2D and 3D, `registerSurfaceResolver` lets a game's own ground (tiles, voxels) answer too, and `playSurfaceSound` plays the footstep or impact at the point. A file written before the new fields still reads.
