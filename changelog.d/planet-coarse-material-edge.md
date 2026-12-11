---
section: Fixed
commits:
  - fix(terrain): keep planet material transitions continuous along coarse edges
---
**Planet terrain blends material colour and normals across adjacent fine patches that share a coarse edge.** The blend no longer fades out at each fine patch corner along that edge.
