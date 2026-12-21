---
section: Changed
commits:
  - "perf(webgpu): a pass that only clears is folded into the next one on its target, and the last picture leaves the depth alone"
  - "perf(render): at Low a height fog is drawn by the scene's own shaders under WebGPU and Vulkan too"
---
**WebGPU and Vulkan draw a frame with less memory traffic.** A frame cleared its target in a pass of its own and then read the whole picture back to draw on it, and laid the finished picture on the screen with a depth buffer nobody used. Those trips to memory are gone, at every quality level and with nothing to turn on; phones gain the most. At Low, height fog is now also drawn by what stands in it instead of over the whole screen, as OpenGL ES and WebGL2 already did. Rose Abbey on a Mali-G51 draws a frame in 49 ms under Vulkan instead of 82, with the same picture; OpenGL ES takes 42. The profiler counts what was saved as `webgpu.passes` and `webgpu.passesFolded`.
