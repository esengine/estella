---
section: Fixed
commits:
  - fix(render): use resolved coverage for sky compositing
---
**Skies show through partially transparent surfaces across their full area.** Sky Atmosphere and custom skies now use resolved alpha on camera passes where it represents coverage. Multisampled cut-outs retain the depth-based guard that keeps sky colour from leaking into foliage over solid ground.
