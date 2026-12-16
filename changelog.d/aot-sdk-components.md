---
section: Added
commits:
  - "feat(aot): a system over one of the SDK's script components compiles - Health, NavAgent, Perception, Name and the rest reach the compiler from a table generated out of the component registry, with the slots ScriptPool gives them"
---
**Compiled systems can use the SDK's own components.** A system that queries `Health`, `NavAgent`, `Perception`, `Name`, `FollowTarget` or another component the SDK defines in script used to stay interpreted, because the compiler only saw components declared in the project. It now knows every SDK component whose fields are numbers, booleans or strings. Components with nested values, such as `Text` with its colours, still keep their systems interpreted.
