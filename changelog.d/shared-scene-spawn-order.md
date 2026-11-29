---
section: Fixed
commits:
  - fix(scene): apply saved sibling order before spawning entities
  - fix(editor): share scene ordering with the SDK loader
---
**Packaged scenes and editor previews use the same saved sibling order.** The scene loader applies that order before spawning, so component iteration and the hierarchy agree even when the scene file's rows are interleaved or contain hidden siblings.
