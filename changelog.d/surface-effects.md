---
section: Added
commits:
  - "feat(surface): a material names the effects a strike or a step shows, spawned on the surface that was touched"
  - "feat(surface): the physical material inspector picks the footstep and impact effects"
---
**Choose decals and particles by surface.** A physical material now names a `footstepEffect` and an `impactEffect`, each a prefab: a puff of dust, sparks, a bullet hole, debris, or all of them in one. `playSurfaceImpact(app, hit)` plays the impact sound and spawns the impact effect on the surface a ray hit, with the effect's +Y turned onto the surface normal; `playMaterialEffect` and `playSurfaceEffect` spawn one kind of effect. A top-down `Footsteps` walker spawns the floor's footstep effect at each foot (`effect` on the walker turns it off). The physical material inspector has a picker for each.
