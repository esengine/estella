---
section: Changed
commits:
  - perf(render): reuse component views during 2D collection
---
**Sprite and UI collection reuses component lookups.** The renderer resolves component pools once per collection for optional data such as masks and hierarchy links, reducing CPU work in scenes with many 2D elements.
