---
section: Fixed
commits:
  - "fix(ssr): fall back to the reflection probe a surface stands in"
---
**Screen-space reflections no longer show the sky inside a room with a reflection probe.** Where a reflected ray found nothing on screen (it left the picture, met the sky, or turned back at the camera), the reflections effect painted in the sky, covering the probe reflection the surface's own shading had. A glossy floor or a puddle indoors could suddenly mirror the sky. It now falls back to what the surface itself would reflect: the reflection probe whose box it stands in, box-projected, with the smallest box winning where they overlap, as for meshes. Outside every probe it still uses the sky.
