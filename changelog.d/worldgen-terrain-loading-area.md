---
section: Fixed
commits:
  - fix(worldgen): keep placing objects as distant terrain loads
---
**A loading terrain only holds up world generation where it reaches.** Objects on ready ground can appear while another part of the world loads. Placement still waits in chunks that overlap the loading terrain, including when the terrain lies entirely inside a chunk.
