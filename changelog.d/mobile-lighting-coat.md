---
internal: The Mobile 3D lighting level draws a clear coat, the layer water reflects and glints through, so water at Low keeps its reflection and ripples; and a cut-out drawn while a frame has no point or spot light keeps its sample coverage.
commits:
  - "fix(render): the Mobile lighting level draws water's reflection and ripples again, and a directional-only cut-out keeps its sample coverage - the small-GPU composition left out the clear coat water reflects through, and the output-transform wrappers' flags shared bits with the frame's light switches, so a wrapped program was the plain one"
---
