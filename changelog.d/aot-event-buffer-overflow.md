---
section: Fixed
commits:
  - "fix(aot): a compiled system that sends many events no longer writes past its event buffer on the web"
---
**A compiled system that sends many events in one frame no longer writes past its event buffer on the web.** The buffer for the events a compiled system sends held 512 values, but the system was told it could write 1024. A system that sent more than the buffer held in one call could overwrite engine memory next to it. It now stops at the room it actually has.
