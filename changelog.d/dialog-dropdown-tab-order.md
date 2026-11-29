---
section: Fixed
commits:
  - fix(editor): keep dropdown tab navigation inside dialogs
---
**Tab stays in the dialog after closing a dropdown.** Keyboard navigation skips controls disabled by their fieldset and controls outside the Tab order, then wraps to the next available dialog control.
