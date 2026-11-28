---
section: Fixed
commits:
  - fix(prefab): honor inherited deferral on prefab variants
---
**Prefab variants inherit deferred loading from their base prefab.** Scene instances and nested variants now keep only their root until opened when the inherited setting is enabled. Variant and instance overrides can still change that setting.
