---
section: Fixed
commits:
  - "feat(aot): compiled functions take unknown, and a loop left by name keeps what it wrote"
---
**A compiled loop left with `break outer`, or by a throw caught outside it, no longer loses the numbers it wrote.** Where the loop ran in its fast whole-number form, the variables it changed went back to what they were before the loop.
