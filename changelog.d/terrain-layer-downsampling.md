---
section: Fixed
commits:
  - fix(terrain): retain texture detail when reducing layer resolution
---
**Terrain layers keep fine material detail at smaller texture sizes.** Reducing a ground or planet material texture now accounts for all source texels covered by each output texel, so thin bright details and material masks survive the texture size limits of desktop and minigames.
