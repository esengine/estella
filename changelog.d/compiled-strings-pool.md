---
section: Changed
commits:
  - "perf(aot): compiled code makes and compares short strings about twice as fast"
---
**Compiled code that makes and compares short strings runs about twice as fast.** Strings now come from the same pool of small blocks that objects use, so a string let go of is reused by the next one of its size rather than going back to the allocator, and strings of up to 16 characters are compared character by character without a library call. A loop that builds words and searches an array of strings for them now runs as fast as it does in the browser's JavaScript.
