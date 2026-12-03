---
section: Changed
commits:
  - "perf(render): draw a recentred cloud shadow map over four frames"
---
**Recentring the cloud shadow map no longer draws all of it in one frame.** When the camera had gone an eighth of the map's reach from where it was drawn, the whole map was drawn again at once. While the eye is still within a quarter of its reach, the new map is now drawn a quarter at a time beside the one in use, and copied over it on the fifth frame; only a jump the old map cannot cover still draws it whole. Weather (overcast, cloud cover) easing from one setting to another no longer counts as new cloud: it redraws a strip at a time as it drifts, like wind does. With the camera moving 400 units a frame for 600 frames on the Terrain & Water example, the map was recentred once, staged over four frames, and drawn whole 0 times; the frame after the copy matched the one before it.
