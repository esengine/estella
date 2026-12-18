---
section: Changed
commits:
  - "feat(aot): compiled systems may call helpers that keep objects or strings in arrays"
---
**Compiled systems may call helpers that keep objects or strings in arrays.** A system whose helper functions held an array of objects or of strings stayed interpreted: reading a field of an element the array does not have throws a `TypeError`, and compiled code could not throw. Now it can, on the web and in Android and desktop builds. The compiled system stops where JavaScript would, and the entities it already wrote and despawned stay so. It throws the same `TypeError` with the same message, and it is reported like an interpreted system's error. A native runtime template older than this keeps such systems interpreted, as before.
