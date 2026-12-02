---
section: Fixed
commits:
  - fix(render): upload native textures directly from pixel buffers
---
**Native games can upload large RGBA textures that exceed the shared scripting heap.** Pixel uploads read the supplied byte view directly, removing the temporary heap copy used by the native texture loader.
