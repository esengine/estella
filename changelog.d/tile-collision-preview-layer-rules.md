---
section: Changed
commits:
  - perf(editor): reuse tile collision rules across preview chunks
  - perf(tilemap): prepare layer collision rules for repeated outlines
---
**Collision previews rebuild faster on large tilemaps.** The editor prepares collision rules once per layer and reuses them when opening the preview or repainting chunks. Changes to tileset collision data or the layer grid refresh those rules.
