---
section: Fixed
commits:
  - "fix(water): under water, what is seen is fogged by how far off it is, and the water is dark below and bright toward the surface"
---
**Under water the far surface and the far bed no longer meet in a line at the horizon.** What the camera saw was fogged by its distance only up to `u_range`, so everything further off kept the same share of its light and the surface's underside ran out to the horizon as bright as it was forty metres away. Geometry is now fogged by its true distance; `u_range` is only what the sky is fogged by. The water's own light is summed along the ray instead of taken at the camera, dimming with depth at every place on it, so a view down is darker than a level one and a view up brighter; a level view is as it was. The sun's shafts are summed over the whole ray too, and walked only for `u_shaftRange`.
