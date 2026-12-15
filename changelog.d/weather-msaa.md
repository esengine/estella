---
section: Fixed
commits:
  - fix(render): align wet surfaces and snow with WebGL multisample depth
---
**Puddle ripples and snow stay aligned with the ground when the camera rolls.** WebGL 2 now measures where the device resolves ordinary multisampled depth and uses the surface slope to reconstruct the pixel centre. The measurement runs asynchronously and is reused until the device is rebuilt.
