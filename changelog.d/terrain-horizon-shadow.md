---
section: Added
commits:
  - feat(terrain): a range throws its shadow across a valley however far off - a land bakes its horizon, and the Terrain hides a sun that stands below it
  - feat(terrain): a land's occlusion picture carries its horizon, and the Terrain it is applied to is told to use it
---
**A Terrain can hide the sun behind ground too far away for a shadow map.** A valley under a range stayed sunlit at dawn once the range lay beyond the sun's shadow distance. A land with `occlusion` now bakes, beside how much sky each place sees, how high the ground stands toward east, south and west (the green, blue and alpha of the same picture; north is what the red leaves over), and the Terrain's new `horizonShadow` (0 to 1, set by `terrain_apply`) hides the sun wherever it stands lower than the ground toward it. One texture read and no pass: it costs the same at any distance. The horizon is four quarters of the compass, so it shades broad valleys and the lee of ranges and not a slot narrower than it is deep; near ground keeps its shadow-map shadows. A shader that lights through `applyLightingSurface` can do the same for its own surface by filling `SurfaceExt.horizon`. A grey occlusion map and a Terrain that leaves `horizonShadow` at 0 draw as before.
