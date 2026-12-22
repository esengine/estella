---
section: Changed
commits:
  - "feat(render): under WebGPU the GPU sorts the lights each pixel is lit by, and a frame carries a thousand"
  - "fix(inspector): a light left out of the frame is told by the rule that left it out - shadow casters keep the brightest, the rest what the view would miss the most"
---
**A WebGPU frame carries up to 1040 lights, in 2D and in 3D.** The first sixteen work as before; past them a compute shader sorts the point and spot lights into cells of the view, and a pixel works out only those that reach its own cell. The `tiledLights` quality setting goes up to 1024 (it was 96), and High starts there. WebGL2 still carries 112, and now sorts them by depth as well as by screen tile, so a street with a row of lamps down it costs less. With 112 lamps on an RTX 3060, drawing a 3D scene takes the GPU a fifth of the time it did under WebGPU and well under half under WebGL2; a 2D scene takes about half under both. Where a scene has more lights than a frame carries, the ones the view would miss the most are kept, instead of the brightest anywhere in the world, and the warning that says so is written once instead of once per light in every frame.
