---
section: Changed
commits:
  - "perf(aot): indices are worked out as integers, small functions are written where they are called, and what does little stays in JS"
---
**Compiled loops over pictures and grids are faster.** An index such as `y * w + x` is worked out as an integer, and a small function of numbers is written where it is called. In our measurements a blur went from 0.4 to 1.3 times the speed of JavaScript, a noise grid from 0.6 to 2, a seeded random sequence from 0.95 to 3.4. An exported function that does too little to win back the cost of being called stays in JavaScript; `all: true` compiles it anyway, in place of `asks: 'all'`.
