---
section: Changed
commits:
  - perf(world): skip prefab geometry during export target checks
---
**Export checks identify streamed scenes sooner.** A scene with its own world declaration can be classified without opening prefab files. Inherited declarations still resolve through prefab roots, and full geometry is prepared when the world is partitioned.
