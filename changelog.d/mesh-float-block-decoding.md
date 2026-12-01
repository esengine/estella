---
section: Changed
commits:
  - perf(mesh): copy bind matrices and morph deltas in blocks
---
**Meshes with morph targets decode faster.** The mesh reader copies bind matrices and morph deltas in blocks on little-endian hosts, including when an export checks the mesh against a platform's skinning budget.
