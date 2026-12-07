---
section: Fixed
commits:
  - "fix(water): under water the water keeps its light at the levels that walk no shafts, dims with depth by its own absorption, and shows no sky"
---
**Under water at the low level the water is the colour it is at the high one, and no stars show through it.** Where the water's light is switched off for its cost the whole of the sun's scattered light went with it, and the rest was dimmed by a second law (`u_lightFalloff` 0.004 a unit) twenty times steeper than the water's own absorption: four metres down a phone saw black water with a bright hull in it. The open-water share of that light is a closed form and stays at every level (`u_shaftWalk` says whether the ray is also walked for shadows and the waves' pattern); the water's own light dims with depth by the absorption it draws with, and `u_lightFalloff` is murk on top of that, 0 by default. Pixels that see nothing are fogged by 400 m of water (`u_range`), not 40: the sky's stars showed through.
