---
section: Changed
commits:
  - "perf(render): at Low a rough surface its lightmap lights whole is drawn as its colour times that light and a plain reflection, and the engine's own mesh program leaves its lights out where none reaches"
---
**Baked levels run up to twice as fast at Low.** Under the Mobile lighting, a wall or floor whose whole light is in its lightmap is now drawn with a program that does only that: its colour, its baked light (with the flicker of Stationary lights) and a plain reflection of the sky. Rose Abbey on a Mali-G51 draws a frame in 42 ms instead of 87 under OpenGL ES, and in 82 instead of 118 under Vulkan. The engine chooses the surfaces itself: rough or without a normal map, opaque, no metal, no glow, no occlusion or roughness map, no wetness or other special layer, and no realtime light in reach. Everything else keeps its full shading. What a surface loses is its normal map, which under baked light showed only in that faint reflection. The new quality setting Simple baked surfaces (`simpleBakedSurfaces`) turns it on or off at any level. To gain from it, bake the lights: set those that never move to Static or Stationary.
