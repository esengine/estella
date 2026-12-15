---
section: Fixed
commits:
  - fix(render): preserve textured sprite edges beside fogged geometry
---
**Translucent sprites keep their edge when the texture changes colour next to a fogged wall.** With MSAA on WebGL2, fog now checks neighbouring opacity and depth independently of texture colour.
