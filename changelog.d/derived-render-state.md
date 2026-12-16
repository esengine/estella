---
section: Changed
commits:
  - "refactor(render): kept render state records what it was made from - the device, the render origin and the content written to the GPU are sources whose revision moves when they change, read by the calls that use them, and a cache made inside tracked() is stale once one it read has moved"
---
**Kept render state now says what it was made from, in one way.** The GPU device and the render origin are each a
source of kept state: losing the device, or moving the origin, changes its revision. The calls that depend on one read
it when they run. Creating a render target, creating a framebuffer and writing content the device does not keep all
read the device, and reading the render origin reads the origin. So a cache made through those calls records its
inputs by being made. The baked sky and cloud panoramas, water caustics, ripples, rain drops, mesh cluster cuts, 2D
shadow masks, the 2D radiance field and planar reflections now use it. Before, each kept its own device generation and
compared it by hand. Nothing draws differently.
