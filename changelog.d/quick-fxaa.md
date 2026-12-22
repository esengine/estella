---
section: Changed
commits:
  - "perf(postprocess): the finishing pass smooths only what is an edge, and tells one from the colour alone where the picture goes straight to the display"
---
**Edge smoothing costs less at Low, and leaves textures alone.** Where the end of the picture is drawn as one pass (Finish in one pass, on at Low), FXAA took nearly every pixel of a brick wall for an edge, since a contrast of 3% was enough. It now asks for an eighth of the display's range, what FXAA's author recommends for high quality: outlines are as smooth as before, and the grain of a surface is no longer blurred. Rose Abbey on a Mali-G51 draws a frame in 28 ms instead of 32 under OpenGL ES, and in 34 instead of 37 under Vulkan.
