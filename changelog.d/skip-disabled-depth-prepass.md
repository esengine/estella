---
section: Changed
commits:
  - perf(render): prepare depth prepass shaders only when enabled
---
**The default renderer skips depth prepass shader preparation.** Enabling the prepass prepares the next scene draw list, including lists for shared camera views, reflections, and light probes.
