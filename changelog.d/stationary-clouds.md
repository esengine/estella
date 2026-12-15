---
section: Changed
commits:
  - perf(render): stop redrawing stationary baked clouds
---
**Baked Clouds reuse a finished panorama while the sky is still.** Skies without mask textures skip repeated cloud draws once every strip matches. Changes in wind, weather, sunlight or the cloud anchor resume updates.
