---
section: Fixed
commits:
  - fix(render): match upper cloud extinction in sky and lighting
---
**Upper clouds now filter sunlight consistently in overcast scenes.** Terrain shadows and volumetric fog use the upper layer’s extinction from Sky Atmosphere, preserving the sunlight that passes through thinner upper clouds.
