---
section: Added
commits:
  - feat(gameplay): share nearby scans between sorted queries and visitors
---
**Interaction prompts can scan nearby entities without sorting every match.** Use `visitNearbyEntities` for a compass or a custom target selector. It shares distance, elevation and filtering rules with `nearestEntities` in 2D and 3D.
