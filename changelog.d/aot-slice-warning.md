---
section: Fixed
commits:
  - "fix(aot): compiled code that sets an array's length and then slices it builds without a GCC warning"
---
**No more spurious GCC warning when compiled code slices an array right after setting its length.** Code such as `xs.length = 2; return xs.slice(7);` compiled with GCC printed an `-Warray-bounds` warning about reading past the array, although the slice was always within it. The generated C now builds cleanly.
