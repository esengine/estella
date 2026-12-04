---
section: Fixed
commits:
  - fix(render): preserve sky coverage in mixed cutout views
---
**Sky stays visible through translucent surfaces beside antialiased cut-outs.** Supported WebGPU and WebGL devices use matching sample masks for cut-out colour and depth, so solid ground behind foliage keeps its colour and nearby translucent surfaces keep their sky contribution. Views that need the hardware coverage path continue to use it.
