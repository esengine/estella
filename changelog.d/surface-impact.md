---
section: Added
commits:
  - "feat(surface): a body with SurfaceImpact makes the sound and effect of what it strikes, off its contacts"
  - "fix(physics2d): the 2D physics resource now says what a hit is made of"
---
**A body can make the impact sound and effect of what it strikes, on its own.** Add `SurfaceImpact` to a bullet, a thrown crate or a hammer head: when its 3D contact or 2D hit meets something whose physical material has an impact sound or effect (a `SurfaceMaterial`, or painted terrain), they play at the contact and the effect's +Y is turned onto the surface. `minSpeed` sets how hard the strike must be, `cooldown` keeps a rattling body from sounding every step, and `sound` / `effect` pick which it makes. Also fixed: 2D ray and shape-cast hits from the running physics world now carry `surface`, as the documentation said (only a hand-built `Physics2DAPI` did before).
