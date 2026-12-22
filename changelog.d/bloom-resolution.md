---
section: Changed
commits:
  - "perf(postprocess): at Low the bloom starts at a quarter of the picture instead of a half and leaves out its finest level, and its glow reaches as far"
---
**Bloom costs about half as much at Low.** At the Low level bloom now gathers the bright light at a quarter of the picture's size on a side instead of a half, and leaves out its finest level. The glow reaches as far and is as bright as before; right around small bright points it is softer. Rose Abbey on a Mali-G51 draws a frame in 32 ms instead of 35 under OpenGL ES, and in 37 instead of 39 under Vulkan. The new quality setting Bloom resolution (`bloomResolution`) sets it at any level, and players can be offered it.
