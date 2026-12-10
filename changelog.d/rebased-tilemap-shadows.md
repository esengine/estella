---
section: Fixed
commits:
  - fix(render): align tilemaps and their shadows after rebasing
---
**Tilemaps and their shadows stay aligned in large 2D worlds.** Parented layers retain their local offsets when the renderer moves its origin, including the painted cells used to block indirect light.
