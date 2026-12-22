---
section: Changed
commits:
  - "perf(render): at Low the scene and the bloom are drawn in four bytes a pixel instead of eight where nobody reads the scene's alpha"
---
**The scene takes half the memory traffic at Low.** In linear color, the picture the scene is drawn into and the bloom are kept in four bytes a pixel (R11G11B10F) at the Low level instead of eight, which a phone's GPU has to read and write every frame. Rose Abbey on a Mali-G51 draws a frame in 26 ms instead of 28 under OpenGL ES, and in 33 instead of 34 under Vulkan. Smooth gradients step by one or two of 255, a little more in blue. The format has no alpha, so a camera laid over another, one that clears to a transparent color and one with a sky laid under its scene keep eight bytes by themselves. The new quality setting Scene color in four bytes (`packedSceneColor`) turns it on or off at any level; turn it off if an effect of your own reads what a material writes in alpha.
