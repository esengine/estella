---
section: Changed
commits:
  - perf(render): skip shading fully blocked lights on WebGL2
---
**WebGL2 skips direct lighting calculations when a light is fully blocked.** This saves material shading work in deep shadow while retaining ambient light and partially lit shadows.
