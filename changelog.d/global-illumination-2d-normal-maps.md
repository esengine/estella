---
section: Added
commits:
  - feat(render): normal-mapped sprites turn toward the 2D global illumination's light
---
**Normal-mapped sprites turn toward the 2D global illumination's light.** The gathered light keeps the way it leans as well as how much there is, so a lit sprite with a normal map is brighter where its texels face an emitter and darker where they face away, as if the light came from 45 degrees above the plane. A sprite without a normal map is lit as before. Under a long emitter, the half of a sprite turned toward it reads about three times the half turned away.
