---
section: Fixed
commits:
  - fix(input): release held Web keys across focus changes
---
**Web games release held keys when focus moves to a form control.** A control that handles its own key events can no longer leave an already held gameplay key stuck down.
