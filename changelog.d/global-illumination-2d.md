---
section: Added
commits:
  - feat(render): 2D global illumination from Emitter2D shapes, by radiance cascades
---
**2D global illumination.** Put a `GlobalIllumination2D` in a scene and `Emitter2D` shapes give light: each lights what is near it in its own shape, round the `ShadowCaster2D` walls in its way, with the soft shadow a wide source casts. A lamp's glass, a lava pool or a neon sign can light a room, at a cost that does not grow with the number of emitters. The light is gathered each frame by radiance cascades at a size the component sets (`resolution`, half the view by default) and added to a lit surface's ambient light. At 1920×1080 it takes about 0.8 ms of GPU time on a desktop GPU, the same on WebGL2 and WebGPU. Light does not bounce off walls yet, and only what is on screen gives light.
