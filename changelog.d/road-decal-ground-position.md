---
section: Fixed
commits:
  - fix(terrain): sample roads at their drawn ground positions
---
**Road decals stay on terrain when moved, turned or scaled.** Ground sampling uses the road mesh's rendered transform, including small offsets under distant parents, and keeps the lift in world units.
