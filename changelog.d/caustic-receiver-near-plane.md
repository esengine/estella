---
section: Fixed
commits:
  - fix(water): clip caustic receivers before depth capture
---
**Objects above the optical window no longer punch holes in water caustics.** The receiver maps clip outdoor geometry before it can hide submerged surfaces, with the same depth range for moving and stationary objects.
