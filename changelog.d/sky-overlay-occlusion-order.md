---
section: Fixed
commits:
  - fix(render): keep ambient occlusion outside layered skies
---
**Fog keeps terrain silhouettes under layered skies.** Ambient occlusion shades the terrain before the sky and its overlays are composited, so fog can still use the separate terrain and sky colors along the horizon.
