---
section: Added
commits:
  - "feat(render): fog lit by point and spot lights"
---
**Point and spot lights can light the air.** The new `froxelFog` post effect (Volumetric Fog (Local Lights)) draws halos around lamps and visible spot beams, shadowed by whatever shadows the light, on WebGL2 and WebGPU with a perspective camera. It works over a grid in screen and depth with temporal accumulation; `froxelFogResolution` and `froxelFogSlices` set its cost per quality level, and Low leaves it out.
