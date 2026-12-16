---
section: Added
commits:
  - "feat(aot): a system over a component with string fields compiles - a script pool stores the field as the string's id, compiled code compares it with a literal and assigns a literal, and the module's literals are registered before it runs"
---
**Compiled systems can use components that have string fields.** A component with a string default, like `{ kind: 'grunt', hp: 10 }`, used to keep every system that queried it interpreted. It is now stored like a number-only component, and a compiled system can compare a string field with a literal (`if (u.state === 'idle')`) and assign one (`u.state = 'flee'`). Building or copying strings (`a + b`, `x.label = y.label`) still keeps a system interpreted, with the reason in the export notes.
