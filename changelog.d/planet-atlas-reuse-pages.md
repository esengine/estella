---
section: Changed
commits:
  - perf(terrain): keep planet page work through atlas resizing
---
**Changing planet terrain quality keeps page work that is still useful.** Pages already being sampled or encoded can finish into the new atlas when its current view needs them.
