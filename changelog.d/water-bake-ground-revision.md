---
section: Fixed
commits:
  - fix(water): key water bakes to the ground they sample
---
**Water zones bake against the ground that defines their shores.** The first bake waits for overlapping ground to load and uses the terrain revision after the bed is applied. This avoids duplicate startup work before water and the vegetation that depends on it can appear.
