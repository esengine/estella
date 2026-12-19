---
section: Added
commits:
  - "feat(aot): compiled systems read and write engine integer fields such as texture and material handles, and use engine enum constants"
---
**More systems can be compiled.** Systems that read engine integer fields, such as a sprite's `texture` and `material` handles or a camera's `priority`, are now compiled. Writing one is compiled when the value is a whole number in the field's range: another integer field's value, a literal, or a local holding only those. Any other write keeps the system interpreted, with the field named in its diagnostic. Engine enum constants such as `UIDisplay.None` are now compile-time constants, `time.get().scale` can be read and written directly, and a number used as a condition (`if (!texture)`) is true or false exactly as in JavaScript.
