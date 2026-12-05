---
section: Fixed
commits:
  - fix(render): respect targeted water exclusions in underwater lighting
---
**Underwater lighting now respects exclusions where water bodies overlap.** A camera inside a volume that excludes one water body sees the underwater color and light absorption of the water that remains.
