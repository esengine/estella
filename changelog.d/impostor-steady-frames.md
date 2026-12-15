---
section: Fixed
commits:
  - perf(render): skip unchanged impostor atlas scans
---
**Scenes with many distant objects spend less CPU time managing impostors.** Once all atlases are ready, unchanged frames skip reading each object's mesh and material again. Changes to the objects or the graphics device still trigger an update.
