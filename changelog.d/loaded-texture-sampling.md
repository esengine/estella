---
section: Added
commits:
  - feat(render): accept loaded textures in sampler settings
---
**Texture sampling helpers now accept loaded texture objects.** Pass the same texture object to `setTextureFilter`, `setTextureWrap`, `setTextureParams` and `Draw.texture`. Each call looks up the current device ID and skips unavailable textures. Numeric arguments still refer to device IDs.
