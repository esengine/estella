---
section: Changed
commits:
  - "refactor(render): kept render state learns it is out of date one way - a Stamp for work done into something kept and a Derived for what a cache makes and frees, on both sides of the wasm boundary, and check-derived-state refuses a device generation compared by hand"
---
**Kept render state now learns it is out of date in one way, everywhere.** A cache uses one of two things:
- a `Derived` for what it makes and frees itself, such as a render target, a program or a buffer, rebuilt and released
  when the device or one of its keys changes;
- a `Stamp` for work it did into something it keeps, such as content drawn, bytes uploaded, a page made or a refusal it
  remembers.

Each had kept a device generation beside its state and compared it by hand. The terrain and planet page atlases, the
water caustics, ripples, spray and wet ground, the baked sky and cloud panoramas, impostor atlases, render textures, GPU
timers, the instance and index uploads, the mesh arena, tilemap strips and GPU particles now all use them. Terrain layer
files are sources in the same model.

Water caustics and ripples that a device refused are tried again on the next device; before, they stayed off for the rest of the run. A new
check refuses a device generation compared by hand.
