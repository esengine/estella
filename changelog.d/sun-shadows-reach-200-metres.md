---
section: Fixed
commits:
  - "fix(render): a sun's cascades reach no further than 200 metres when no shadow distance is set - a planet or a streamed land put geometry kilometres away, the cascades spread to its far side and every texel near the camera grew wider than a person, so no shadow showed"
---
**A sun casts shadows in a world kilometres wide.** With no shadow distance set, a perspective sun spread its cascades over all the scene's geometry, and on a planet or a large streamed land that is kilometres: every shadow texel near the camera was wider than a person, so neither a character nor a rock cast a visible shadow. The cascades now reach no further than 200 metres unless the quality setting `shadowDistance` asks for more; a scene smaller than that is drawn as before.
