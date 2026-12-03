---
section: Fixed
commits:
  - fix(render): stream textures for orthographic mesh placements
---
**Instanced meshes retain texture detail in orthographic views.** Texture streaming now sizes placements by projected scale, so moving the camera toward or away from the mesh keeps its texture demand steady. Changing orthographic zoom updates the demand.
