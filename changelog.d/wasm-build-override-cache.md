---
section: Fixed
commits:
  - fix(build): isolate temporary wasm build configuration
---
**Temporary CMake options take effect on Web and minigame builds.** The build cache tracks the options of the engine it published, including when a build is forced. The standard build uses its own CMake configuration when you switch back from an experiment.
