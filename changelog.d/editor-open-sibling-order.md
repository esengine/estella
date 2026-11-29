---
section: Fixed
commits:
  - fix(editor): honor saved sibling order when opening scenes
  - refactor(scene): share saved sibling ordering with the editor
---
**The Outliner and preview honor the saved sibling order when opening a scene.** Valid children listed by their parent appear first. Other children follow in file order, and the same order survives editing, undo and reopening.
