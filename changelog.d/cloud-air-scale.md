---
section: Fixed
commits:
  - fix(render): keep cloud heights in world units under scaled atmospheres
---
**Thin atmospheres now light clouds at the correct height at sunset.** Sky reflections and ambient lighting use the same cloud heights as the camera, so thinning the air no longer moves the observer above a visible deck.
