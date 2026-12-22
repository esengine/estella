---
section: Changed
commits:
  - "perf(aot): loops that step through a picture test their indices once, and an array only read is not copied back"
---
**Compiled loops that step through pixels are faster, and arrays that are only read are no longer copied back.** An index such as `(row + x) * 4 + 1` is tested once before the loop instead of at every access: turning a distance field into RGBA went from 0.7 times the speed of JavaScript to about the same, and shrinking a picture from 1.3 to 1.5. A function that takes a large typed array and does not write it skips one copy of it: adding up a million numbers went from 0.6 to 0.8.
