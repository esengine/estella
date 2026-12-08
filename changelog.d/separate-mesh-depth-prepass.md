---
section: Fixed
commits:
  - fix(render): keep shadow-only vertex offsets out of the camera depth prepass
---
**Meshes stay visible when their material gives the shadow silhouette a different vertex offset.** The camera depth prepass follows the colour pass's vertex hook, while shadow maps continue to apply the shadow-specific offset.
