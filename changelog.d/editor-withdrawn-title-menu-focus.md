---
section: Fixed
commits:
  - fix(editor): keep title-bar focus when an open menu disappears
---
**The title bar stays keyboard-accessible when a plugin withdraws its last command.** If the open menu disappears, keyboard focus moves to an adjacent menu. Focus already on another control stays there.
