---
section: Changed
commits:
  - "perf(aot): objects no one else holds are no objects at all, the rest are made and read faster, and only what was written of them is copied back"
---
**Compiled code on objects is faster, most of all vector math.** `p = add(p, scale(v, k))` makes no objects any more: in our measurements it went from 0.3 times the speed of JavaScript to 4. Objects that are kept are made and let go of faster, and walking a list of them counts nothing. Handing an array of objects to a compiled function costs about a quarter of what it did, and only the fields it may have written are copied back. An exported function that goes only once over such an array stays in JavaScript, where it is faster; `all: true` compiles it anyway.
