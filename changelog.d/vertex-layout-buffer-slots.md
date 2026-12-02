---
section: Changed
commits:
  - perf(webgl): record vertex buffer slots in layouts
---
**WebGL reuses each vertex layout's buffer slots during draws.** The device records the slots when it registers the layout and rejects layouts whose attribute count exceeds the engine limit.
