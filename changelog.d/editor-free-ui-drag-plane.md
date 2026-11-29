---
section: Fixed
commits:
  - fix(viewport): measure free UI drags on the rendered layout plane
  - fix(editor): keep the grabbed point under the pointer on tilted UI
---
**Dragging a widget in Select mode keeps the grabbed point under the cursor.** Absolute UI moves use the Canvas layout plane in perspective views. Widgets dragged together under one parent keep their spacing when snapping, and Alt-drag places the copy even before its first layout pass.
