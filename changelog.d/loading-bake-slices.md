---
section: Changed
commits:
  - perf(runtime): advance bake jobs between frames and pace shader warmup
---
**Loading screens can advance scene bakes while waiting for a frame.** Use `Bakes.advanceJobs` with a time budget to continue jobs while the GPU is busy. Shader warmup polls outstanding links between draws and stops when the app closes.
