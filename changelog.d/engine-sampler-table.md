---
internal: The samplers the engine injects are one table in EngineTextureUnits.hpp that the shader tools read, and a gate counts the textures each built-in shader reads; nothing a project draws changes.
commits:
  - refactor(render): one table of the samplers the engine injects, read by the shader tools
---
