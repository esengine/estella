---
section: Added
commits:
  - "feat(surface): a ray hit carries what it hit is made of, and Footsteps follow the floor's material"
  - "feat(surface): the physical material inspector edits surface, sounds and trace"
---
**A ray or cast hit now says what it hit is made of, and a top-down walker follows its floor's material.** A 3D `raycast`, `sphereCast`, `boxCast` and `raycastAll`, and a 2D `raycast` and shape cast, carry `surface` when the thing hit has a `SurfaceMaterial` (a hit on a terrain is the layer painted strongest there; a thing standing on it is its own material). A physical material also has a `trace` (`ripple`, `print` or `none`), a sprite with a `SurfaceMaterial` is a floor for `Footsteps`, which leave that mark and play the material's footstep sound (`sound` on the walker turns it off). The physical material inspector edits the surface name, both sounds and the trace.
