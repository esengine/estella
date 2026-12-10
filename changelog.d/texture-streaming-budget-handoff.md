---
section: Fixed
commits:
  - fix(render): reserve texture streaming budget during LOD changes
---
**Texture streaming stays within the budget during camera transitions.** Pending texture moves reserve their space, so a texture that needs more detail waits until the textures being reduced have freed enough room.
