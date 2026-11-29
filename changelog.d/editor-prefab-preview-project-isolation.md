---
section: Fixed
commits:
  - fix(editor): isolate prefab previews across project switches
---
**Prefab details previews stay with their project.** Switching projects clears the old picture and cancels its requests. A new request waits for the new asset index, even when its prefab has the same relative path.
