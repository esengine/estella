---
section: Added
commits:
  - fix(render): height fog can be lit by the sky - its colour was the light it gave, as bright at midnight as at noon, so at night a glowing veil flattened every shape in the land to the same pale cut-out
---
**Height fog can be lit by the sky.** Height Fog's new Lit by Sky (`u_skyLit`) makes its colour what the fog does to the sky's light rather than the light it gives, so the haze darkens and turns with the sky at dusk and at night instead of glowing over a dark land. A Time of Day leaves the colour of such a fog to the sky rather than dimming it a second time. Off by default: existing scenes look as they did.
