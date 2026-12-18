---
section: Fixed
commits:
  - "fix(aot): systems compiled by GCC answer +0 for a subtraction from zero"
---
**Systems compiled with GCC answer +0 for a subtraction from zero.** GCC 16 rewrote `0 - x` as `-x` when it believed `x` could not be -0, for example `0 - Math.abs(v)`, so at `v = 0` compiled code gave -0 where JavaScript gives +0. GCC builds of compiled systems (a native desktop build on a GCC host) now keep the subtraction, at no measurable cost. Clang and the web build were not affected.
