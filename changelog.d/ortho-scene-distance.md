---
section: Fixed
commits:
  - "fix(render): an orthographic view measures scene distances from the camera - they were measured from the render origin's plane, so a shader comparing them with a number, and the SSR plane test, changed when the origin moved"
---
**Orthographic views measure scene distances from the camera.** In an orthographic view, `distanceToEye` and the
scene-depth copy (`u_sceneDepthMap`) gave distances from a plane through the render origin. A material that compared
them with a fixed number, and the reflections' test for "same surface", gave different answers each time the origin
moved. They now run from the plane the camera stands on. Shaders that subtract two distances, as water and ground blending do,
see no change; one that compared an absolute distance in an orthographic view needs its number measured from the camera.
