---
section: Fixed
commits:
  - fix(render): darken only indirect light with screen-space occlusion, read from a screen-layer array
---
**SSAO and GTAO no longer darken sunlight.** The occlusion effects multiplied the finished picture, so a sunlit crease, the foot of a wall or the underside of a ledge lost its direct light and highlights along with the ambient. Where the scene draws a depth prepass (medium and high quality), the effect is now worked out from that depth before the scene is lit, and lit materials apply it with their own occlusion map to the ambient and sky light, reflections, clearcoat and sheen alone. In a test scene a sunlit floor at a box's foot reads 230 of 232 instead of 224. Without a prepass, and in scenes drawn in layers (refraction, water seen from above, a depth fade), the effect still darkens the finished picture.
