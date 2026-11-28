---
section: Fixed
commits:
  - fix(editor): recover unavailable prefab instances when their assets return
---
**Missing prefab placeholders recover in an open scene.** When the prefab or its missing dependency returns, the editor rebuilds the instance with its saved overrides, scene placement, attached entities, and selection.
