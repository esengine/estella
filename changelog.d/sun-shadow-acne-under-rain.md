---
section: Fixed
commits:
  - "fix(render): fit sun shadows to what casts or can receive them"
---
**Rain no longer covers the ground in stripes of shadow under a low sun.** The rain's falling drops are an unlit mesh with world-sized bounds, and the sun's shadow map was fitted to them as well: its depth ran over a billion units, too coarse to tell a floor from itself, so open ground under a low sun broke into rows of jagged dark bands and walls into sawtooth columns. A mesh that neither casts a shadow nor is lit no longer counts in where a sun's map reaches, and a cascade reaches back toward the light only as far as something stands there to cast. Shadows of real casters stay where they were.
