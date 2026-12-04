---
section: Fixed
commits:
  - fix(render): preserve sky coverage in WebGL layered refraction
---
**The sky remains visible through intentionally translucent surfaces in layered WebGL2 scenes that contain alpha cutouts.** With programmable sample masks, the renderer uses the preserved colour samples for sky composition when glass and ordinary transparency appear in the same view.
