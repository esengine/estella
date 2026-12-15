---
section: Fixed
commits:
  - fix(render): preserve HDR radiance in cached custom skies
---
**HDR highlights in static skies.** Custom skies now retain bright colours when the cached panorama takes over. Lowering sky brightness reveals the original highlight gradient instead of a flat grey patch.
