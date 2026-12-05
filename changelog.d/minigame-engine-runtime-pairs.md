---
section: Fixed
commits:
  - fix(export): keep mini-game engine runtime artifacts paired
---
**Mini-game exports keep their runtime files together.** If the lite runtime is incomplete, the exporter ships the full runtime. A project that requires EmscriptenGLX gets a build error when its runtime pair is missing.
