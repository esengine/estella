---
section: Changed
commits:
  - perf(animation): prepare sprite clip geometry once per load
---
**Long sprite animations prepare their frames faster when loading.** The engine evaluates whether a clip controls sprite size and pivot once before preparing its frames, including clips that set an offset on only one frame.
