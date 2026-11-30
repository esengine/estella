---
section: Changed
commits:
  - fix(app): pass over one animation frame at most while the GPU finishes the last
  - feat(app): wait for the GPU between frames only when a project asks
  - feat(editor): offer waiting for the GPU between frames as a project setting
---
**A web or mini-game no longer waits for the GPU before starting a frame, unless the project asks.** The wait cost up to
half the frame rate whenever the GPU was busy (27 fps against 56 on a Pixel 5) and could hold a light game near 20 fps.
A game that would rather not show input late when the GPU cannot keep up turns it on with `quality.waitForGpu` (Project
Settings, Wait for the GPU between frames) or `App.setWaitForGpu`; it then passes over one animation frame at most, and
profile captures record each as `gpuSkips`.
