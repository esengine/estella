---
section: Fixed
commits:
  - fix(prefab): package extensionless instance and variant sources
---
**Exports keep extensionless prefab sources used by a scene.** Indexed prefab files can be reached through scene instances, variant bases, or nested mounts and still expand after packaging.
