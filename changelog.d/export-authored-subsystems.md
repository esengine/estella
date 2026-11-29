---
section: Fixed
commits:
  - fix(export): detect subsystems from authored component slots
---
**Keep lean exports small when custom data uses built-in component names.** SDK selection scans scene and prefab components, instance edits, and material shaders without treating custom data and editor metadata as components. This also speeds up subsystem detection in large scenes.
