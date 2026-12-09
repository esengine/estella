---
section: Changed
commits:
  - perf(terrain): reuse stable flat terrain node placement
---
**Flat terrain takes less CPU work in steady views.** Flat terrain and planets now share placement checks, and flat terrain refreshes its render nodes when baked surface slots or displacement bounds change.
