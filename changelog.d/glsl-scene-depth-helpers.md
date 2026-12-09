---
internal: The GLSL scene-depth header gains scenePerspectiveRay and scenePerspectiveDepthToView, the two helpers the WGSL header split out for GPU particle collisions, so the shader-blocks gate finds a twin for each; what a shader draws is unchanged.
commits:
  - "refactor(render): the GLSL scene-depth header names the perspective ray and depth-to-view helpers the WGSL one gained"
---
