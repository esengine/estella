---
section: Changed
commits:
  - "perf(aot): compiled code computes a remainder of integers as an integer and checks an object or a string for undefined once"
  - "refactor(aot): compiled code speculates loop by loop - a loop's bound, stride and index held as integers behind one entry check, the loop as written behind it"
  - "perf(aot): compiled code holds a 32-bit integer in 32 bits and reads and writes integer typed arrays as integers"
  - "perf(aot): compiled code computes a number that is always whole as an integer - bitwise operators work on their 32 bits and their sums stay integers, with no double between them"
  - "refactor(aot): the compiled-code runtime is C files of its own - the header a module includes is put together from them, its constants macros"
---
**Compiled code that uses bitwise operators and integer arithmetic runs several times faster.** A number that is always a whole number is now computed as an integer in the C the compiler writes: `|`, `&`, `^`, shifts, `>>>`, `Math.imul` and `Math.clz32` work on their operands' 32 bits, and sums, differences and products of such numbers stay integers, where each step used to go through a double. A local that only ever holds such 32-bit results is kept in 32 bits, and an element of an `Int32Array`, `Uint8Array` or another integer typed array, read where it is known to be there or written from an integer, goes in and out with no double either. A loop whose bound or stride comes from a parameter holds them, and the index made from them, as integers too, behind one check as it starts. A remainder of such numbers (`i % 64`) is one too, and an object or a string whose field or method was already read is not checked for undefined again. A grid kernel of this kind ran in a quarter of the time. Answers are the same, to the bit.
