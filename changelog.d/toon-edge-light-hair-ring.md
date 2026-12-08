---
section: Added
commits:
  - "feat(render): Toon draws a light along depth edges and a ring of shine across hair"
---
**Toon draws an edge light and a ring of shine on hair.** `u_edgeLightWidth` lights a line inside the shape's edge wherever something farther lies just past it — a jaw before a neck, an arm before the body, the whole against the sky; a frame with it copies the scene's distances, and at `0` it does not. `u_hairRing` lays a band of shine across drawn hair, on the lit side, that follows the head. A shader of your own can say when it reads the scene's distances with `#pragma scenedepth`.
