---
section: Added
commits:
  - "feat(terrain): a project can keep a terrain's pages on the main thread - terrainPagesOnWorkers in the runtime settings"
  - "feat(settings): Ground pages on workers, in a project's runtime settings"
---
**A project can keep a terrain's pages on the main thread.** A terrain's pages are made on the planning workers where the host has them, which on a mini-game is the one worker everything shares, and which keeps a second copy of the heightmap. `Ground pages on workers` in a project's runtime settings (`terrainPagesOnWorkers` in its runtime config), turned off, makes them on the main thread a piece a frame as they were before, so the worker stays free for plants and the world and the heightmap is held once. On by default.
