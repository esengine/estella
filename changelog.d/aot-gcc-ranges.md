---
section: Fixed
commits:
  - "fix(aot): a compiled system built with GCC computes what the interpreted one does - GCC's range reasoning bounded a factor of a NaN product and folded later code wrongly, so exports compiled by GCC get -fno-tree-vrp -fno-tree-dominator-opts"
---
**Compiled systems built with GCC give the same numbers as the interpreted ones.** GCC's optimiser could mis-handle a calculation involving NaN and fold later code to a wrong value, in desktop exports compiled by GCC (when clang is not installed). Estella now builds compiled systems with two GCC optimisations turned off. Builds with clang, emscripten, Android and iOS were not affected.
