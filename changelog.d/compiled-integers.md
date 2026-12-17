---
section: Changed
commits:
  - "perf(aot): compiled code computes a number that is always whole as an integer - bitwise operators work on their 32 bits and their sums stay integers, with no double between them"
  - "refactor(aot): the compiled-code runtime is C files of its own - the header a module includes is put together from them, its constants macros"
---
**Compiled code that uses bitwise operators and integer arithmetic runs several times faster.** A number that is always a whole number is now computed as an integer in the C the compiler writes: `|`, `&`, `^`, shifts, `>>>`, `Math.imul` and `Math.clz32` work on their operands' 32 bits, and sums, differences and products of such numbers stay integers, where each step used to go through a double. A grid kernel of this kind ran in a quarter of the time. Answers are the same, to the bit.
