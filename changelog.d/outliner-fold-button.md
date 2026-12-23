---
section: Changed
commits:
  - "feat(outliner): the whole tree folds and opens with a button on the scene's row, and stays as it was left"
---
**The Outliner folds with one click.** Collapse All and Expand All are buttons at the right end of the row that names the scene. They were in the menu of the empty space below the tree, which a scene that fills the panel does not have. An unsaved scene and a prefab being edited have that row too, and while the game runs the buttons are at the end of the running world's row. What is folded now stays folded, and the search stays, when the game stops; they were lost, and the next entity added opened the whole tree again. A scene opened after one with as many entities no longer starts folded.
