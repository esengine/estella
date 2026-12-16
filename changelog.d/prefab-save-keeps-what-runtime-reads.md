---
section: Fixed
commits:
  - "fix(prefab): extractPrefab keeps each entity's metadata"
  - "fix(prefab): saving and playing a prefab keeps what the runtime reads"
---
**Saving a prefab or a scene no longer drops what the game reads from it.** Saving a prefab in Prefab Mode kept a Virtual root's mark, and every other entity's metadata, instead of losing it, so scenes that use it still open it on demand. Play makes a virtual instance as its root alone and opens the rest when asked, as an exported game does, instead of building it whole. A pasted or dropped entity authored hidden (`visible: false`) is left out in the editor as it is after a reload and in the game. A scene keeps its own name when saved instead of taking the project's. Hiding, locking or foldering a child of a prefab instance in the Outliner survives saving and reopening.
