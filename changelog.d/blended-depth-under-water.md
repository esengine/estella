---
section: Fixed
commits:
  - "fix(render): a blended mesh that writes depth is drawn in a scene with water - the blended draws go under the water for its refraction and again over it, and one that wrote its depth the first time failed its own depth test the second, so a non-opaque mesh with an unblended material vanished"
---
**A mesh that is not Opaque no longer disappears from a scene with water.** Where something reads the picture behind it
(water, refracting glass), the translucent draws are drawn twice: under it, for what it refracts, and again over it. A mesh
with Opaque off whose material is unblended and writes depth (as a modelled rock's is) wrote its depth the first time and
failed its own depth test the second, so it was not drawn at all, against the sky or against the ground. It is drawn now.
