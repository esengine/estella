---
section: Fixed
commits:
  - "fix(render): Android's GLES backend no longer times the GPU with a timer query - on a Mali-G51 every frame the query spanned was dropped and a 3D scene showed black"
---
**A 3D scene no longer shows black on Android phones whose GPU driver mishandles timer queries.** On Android's OpenGL ES backend (the default) the engine wrapped each frame in a GPU timer query; a Mali-G51 phone (driver r18p0) dropped every frame the query covered, so a 3D project showed a black screen while 2D looked fine. The GLES backend no longer uses timer queries: the frame's time comes from the frame clock, and the Vulkan backend still measures the GPU.
