---
section: Fixed
commits:
  - "fix(render): prevent screen-space reflections from hitting their source surface"
---
**Screen-space reflections preserve hits across wide camera depth ranges.** The ray now accounts for depth precision when leaving a surface, preventing false hits on the same floor from hiding reflected objects.
