---
section: Changed
commits:
  - perf(material): submit texture changes incrementally
---
**Animated textures update only their changed bindings.** Water ripples and other effects that swap textures send the changed sampler to the engine and to instances that inherit it, reducing CPU work from repeated material submissions.
