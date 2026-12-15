---
section: Fixed
commits:
  - perf(render): avoid rescanning impostors for unrelated mesh edits
---
**Animated foreground materials cost less CPU time in scenes with many distant objects.** When the change history shows that only ordinary meshes changed, the renderer skips checking every impostor again.
