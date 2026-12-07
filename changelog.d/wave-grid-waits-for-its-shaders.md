---
section: Fixed
commits:
  - "fix(water): the wave grids wait for their shaders, so a zone made where shaders compile in the background does not settle on a sea with no swell"
---
**A sea made while shaders were compiling in the background kept its swell.** With `asyncShaderCompile` on, a water zone switched on during play took its settling steps before the wave grid's program was ready: the steps drew nothing and were counted all the same, so the zone settled flat for good, with no swell inside it and `Waters.sample` reading still water where the open sea had waves. The grids now wait for their programs before they step or are read back.
