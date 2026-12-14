---
section: Added
commits:
  - feat(render): draw loaded textures without exposing device ids to game code
---
**Draw.texture and Draw.textureRotated accept loaded textures directly.** Pass the whole result from `loadTexture` or `loadTextureRaw`. Each draw uses the current device ID and skips unavailable textures. Numeric arguments still refer to device IDs.
