---
section: Fixed
commits:
  - fix(terrain): keep complete layer textures during a partial reload
---
**Terrain and planet layers keep drawing while their textures are replaced.** If a texture is temporarily unreadable during a live reload, the last complete texture set stays visible. The new set appears once all its named textures can be read.
