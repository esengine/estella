---
section: Fixed
commits:
  - fix(render): keep probe volumes aligned after rebasing
---
**Baked lighting and reflections stay on the intended geometry in large worlds.** Parented light and reflection probes retain their authored offsets when the render origin moves.
