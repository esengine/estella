---
section: Fixed
commits:
  - fix(water): refresh caustic receivers for animated foliage
---
**Water caustics follow foliage as it moves in the wind.** Foliage with a grass placement map goes into the moving receiver map, so its old position no longer holds the projected light in place.
