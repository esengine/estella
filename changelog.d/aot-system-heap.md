---
section: Added
commits:
  - "feat(aot): compiled systems build arrays, objects and text within a call and read constant arrays, and an early return no longer drops the commands appended before it"
---
**Compiled systems can use arrays, objects and strings.** A system body can build arrays, objects and strings that it uses within a single call. The compiled code frees them before the call ends. It can also pass them to helper functions, take them back as return values, and read top-level constant arrays such as `const COLORS = [...]`, provided no code writes to them. Where a string literal is compared with or stored into a component's string field, it works as before.

**Fixed.** In a compiled system, a `return` reached after a command such as a despawn had been issued lost that command, so the entity stayed alive. The system now hands over every command issued before it returns.
