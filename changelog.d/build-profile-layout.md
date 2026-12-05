---
section: Fixed
commits:
  - "fix(build): keep profile controls visible in narrow dialogs"
  - "fix(editor): preserve build profile controls in narrow dialogs"
---
**The build profile picker stays usable in narrow windows.** The profile selector takes the available row width, and the delete confirmation wraps below it, so long profile names leave the picker and its keyboard navigation reachable.
