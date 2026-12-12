---
section: Added
commits:
  - "feat(render): a sky can take the ground's bounce off the faces turned from the sun - the nine coefficients hold the ground as one sunlit floor round every point, so a backlit rock was lit as much from below as from the sky and every face of its shaded side read alike"
---
**Backlit rocks and walls keep their shape.** Sky Atmosphere has a new **Shaded Side Bounce Loss**: the ground in front of a face
turned from the sun lies in that face's own shadow, so this much of the ground's bounce is taken off it. The shaded side of a
rock then reads by the sky above and darkens toward its foot, instead of being lit alike from every side. 0 (the default)
leaves the lighting as it was.
