---
section: Fixed
commits:
  - fix(render): keep distant caustics stable through camera roll
---
**Distant caustics stay stable as the camera rolls.** The water surface and underwater views now filter tiny sunlight patterns against the longest projected pixel span, so turning the camera does not bring back flickering speckles on the bed.
