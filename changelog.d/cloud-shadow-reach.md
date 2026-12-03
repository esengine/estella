---
section: Fixed
commits:
  - "fix(render): let a scene set the cloud shadow map's reach"
---
**Cloud Shadow Reach (km) is a Sky Atmosphere parameter.** The cloud shadow map's reach (`u_cloudShadowExtentKm`) was declared by the sky's shader but not listed among the effect's parameters, so a volume could not set it and every scene drew its 512-texel map over 16 km each way: a 62 m texel. The Terrain & Water example, seen to 1.2 km, now sets 2 km, an 8 m texel. While the sky's upper cloud layer has no cover, its faster wind no longer makes the map's strips be drawn again: on the example the map was being drawn whole every third frame as the clouds drifted at 2 km, and is now drawn a strip a frame, with no frame cost measurable against 16 km.
