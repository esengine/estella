---
section: Fixed
commits:
  - fix(export): report stale mini-game runtime builds
---
**Mini-game exports warn when a locally built runtime predates the engine source.** The command-line exporter identifies the WebAssembly variant it actually packaged and prints the command to rebuild that variant.
