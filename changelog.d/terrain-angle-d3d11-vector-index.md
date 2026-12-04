---
section: Fixed
commits:
  - fix(terrain): read layer vectors without dynamic indexing so ANGLE D3D11 keeps the context
---
**Layered Terrain no longer loses the WebGL context in Chrome and Edge on Windows.** The layer shader and the sculpt brush indexed a `vec4` by a loop counter or a uniform; ANGLE's D3D11 backend failed to recompile that pixel shader at the first ground draw, and the page lost WebGL2 until reloaded. They now pick the component with a static selection (esengine/estella#253).
