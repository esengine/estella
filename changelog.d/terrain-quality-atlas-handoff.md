---
section: Fixed
commits:
  - fix(terrain): keep baked surfaces visible during atlas replacement
---
**Replacing the terrain height atlas preserves its baked surface during the switch.** The current atlases continue to draw until the new geometry and its first surface pages are ready. The terrain can use its live material if the replacement surface cannot finish baking within the handoff window.
