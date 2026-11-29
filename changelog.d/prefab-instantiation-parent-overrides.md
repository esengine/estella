---
section: Fixed
commits:
  - fix(prefab): apply parent overrides during direct instantiation
---
**Directly instantiated prefabs keep their authored parent overrides.** Runtime spawning and UI pages apply parent changes before sorting children, matching instances loaded with a scene.
