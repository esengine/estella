---
section: Changed
commits:
  - perf(render): a flat lit surface takes the environment as its indirect light without indexing the probe run - only resident 3D geometry is given one, and a lit sprite's program links in about 0.8 s instead of 1.7 s under ANGLE D3D11
---
**Lit sprites, tilemaps and other flat lit surfaces compile about twice as fast on the web.** Their shader no longer carries the light-probe lookup that only 3D meshes use. Under WebGL on Windows a lit sprite material's program now takes about 0.8 s to compile instead of 1.7 s, so a game that opens on lit 2D art shows it sooner. Nothing they draw changes.
