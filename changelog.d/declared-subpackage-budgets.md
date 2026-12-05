---
section: Fixed
commits:
  - fix(export): measure each declared mini-game subpackage separately
---
**Mini-game exports use each declared subpackage root when enforcing per-package limits.** Packages under a shared parent are measured separately, and directories inside a single package count together.
