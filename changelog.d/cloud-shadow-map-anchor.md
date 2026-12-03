---
section: Changed
commits:
  - "perf(render): keep the cloud shadow map in place while the camera moves"
---
**A moving camera no longer redraws the whole cloud shadow map every frame.** The map was centred on the eye along the sun's rays as well as across them, so any movement of the camera, or of the sun, changed its matrix and drew all of it again (1.7 ms at 1080p on the Terrain & Water example). It now stays where it was drawn until the eye is an eighth of its reach away across the rays, and keeps the rays it was drawn along until the sun has turned by what moves a shadow half a texel; the rest of the shadow atlas may be laid out again around it without touching it. With the camera moving 5 m a frame for 240 frames the map was redrawn whole 0 times instead of 239.
