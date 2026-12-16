---
section: Fixed
commits:
  - "fix(aot): a compiled system that takes Commands before an EventWriter sends its events intact - the runtime looked each record's length up by the writer's place in the list instead of the slot the record names, so every event after the first came out empty or shifted"
---
**A compiled system with both `Commands()` and an `EventWriter` sends its events intact.** When `Commands()` came before the writer in the parameter list, the compiled build read every sent event at the wrong length, so the events arrived empty or with their fields shifted. The interpreted build was not affected.
