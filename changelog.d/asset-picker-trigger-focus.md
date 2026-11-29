---
section: Fixed
commits:
  - fix(inspector): restore asset picker focus on close and selection
---
**The asset picker returns focus to its field after selection, Escape or a second tap.** List and thumbnail views both follow this behavior. Clicking another field still lets that field receive focus.
