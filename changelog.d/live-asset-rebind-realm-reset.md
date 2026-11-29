---
section: Fixed
commits:
  - fix(asset): retire pending live replacements when a realm resets
---
**Late asset loads from a released realm no longer hold up live updates.** Each realm waits for its own replacements, and a completed load from a released realm gives up its receipt without binding to the new world.
