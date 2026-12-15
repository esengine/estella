---
section: Changed
commits:
  - perf(render): defer the unused Model batch shader on asynchronous WebGL builds
---
**Model materials now skip an unused WebGL compilation when loading a mesh.** With asynchronous compilation enabled, Model, Ground Blend, Tree and Tree Ground compile their batch program on first use. Mesh draws still request their own shader variants.
