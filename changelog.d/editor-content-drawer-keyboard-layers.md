---
section: Fixed
commits:
  - fix(editor): keep keyboard focus on the active dialog layer
---
**Content Browser dialogs keep keyboard focus while open.** Tab stays in the top dialog, and Escape closes one layer at a time, from an open picker to its dialog and then to the drawer. Each close returns focus to its opener when available.
