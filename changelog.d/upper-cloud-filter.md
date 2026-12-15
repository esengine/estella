---
section: Fixed
commits:
  - fix(render): preserve upper cloud detail in baked skies
---
**Baked skies retain small backlit clouds.** Filtering now follows the lower cloud layer that needs it. Fine detail in the higher layer stays visible as the panorama takes over or the camera rises above the lower clouds.
