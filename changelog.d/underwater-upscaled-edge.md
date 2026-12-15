---
section: Fixed
commits:
  - fix(water): retain underwater attenuation along upscaled sky edges
---
**Submerged silhouettes no longer show a bright outline against the sky at reduced render resolutions.** The underwater effect now keeps the foreground used for tone mapping in sync with the water colour, including when the effect is partially blended.
