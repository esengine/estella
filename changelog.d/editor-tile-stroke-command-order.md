---
section: Fixed
commits:
  - fix(editor): settle live tile strokes before other edits on the layer
---
**Undo, redo and tile replacements stay applied during a brush drag.** A command that changes the same tile layer first rolls back the unfinished stroke, so releasing or canceling the pointer leaves the viewport and the saved scene in sync.
