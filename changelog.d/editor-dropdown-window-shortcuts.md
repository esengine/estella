---
section: Fixed
commits:
  - fix(editor): keep dropdown shortcut guards local to their window
---
**Dropdowns only guard shortcuts in their own window.** A dropdown left open in a detached panel no longer blocks commands in the main editor, and Escape still returns focus to the dropdown's trigger.
