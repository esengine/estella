---
section: Fixed
commits:
  - fix(render): keep scaled sky edges consistent with explicit grade defaults
---
**Explicit colour grading defaults no longer brighten backlit edges at reduced resolution.** A linear screen grade with only exposure adjusted now preserves the same sky coverage whether the remaining controls are set to their defaults or left unset.
