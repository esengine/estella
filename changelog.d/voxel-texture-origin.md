---
section: Fixed
commits:
  - fix(voxel): keep terrain textures fixed across render origin shifts
---
**Voxel terrain textures stay in place when the render origin moves.** Triplanar terrain layers keep their world-space phase and respect each texture's repeat, mirror, or clamp settings.
