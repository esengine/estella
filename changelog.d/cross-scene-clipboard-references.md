---
section: Fixed
commits:
  - fix(editor): clear external entity links when pasting across scenes
---
**Cross-scene paste preserves internal links and clears references to entities left behind.** UI targets and ordered joint slots can no longer connect to unrelated entities with the same IDs in the destination scene.
