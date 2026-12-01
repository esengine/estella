---
section: Fixed
commits:
  - fix(editor): a closed document tab stays closed when the project opens again
---
**A document tab you closed no longer reopens by itself the next time the project opens.** Closing a tab with no unsaved edits closed only the tab and left its document open behind it (a tab's Close and Close Others menu items, and a floating group's close, never closed the document at all), and the editor remembers which documents were open: a Tileset tab closed before quitting came back on every start. Every way a tab closes now closes its document too, asking first when it has unsaved edits, and the editor remembers only the tabs that are still open.
