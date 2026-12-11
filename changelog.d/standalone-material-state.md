---
section: Fixed
commits:
  - fix(render): preserve resolved state in material exports
---
**Standalone material exports retain inherited render state.** Exporting a material instance with `Material.toAssetData` preserves its effective blend, depth and culling settings. Numeric uniforms supplied as arrays are saved as asset-compatible numbers or vectors.
