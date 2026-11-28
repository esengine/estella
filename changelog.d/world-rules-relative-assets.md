---
section: Fixed
commits:
  - fix(worldgen): preserve world rule asset paths through export
---
**World rules resolve relative model and plant asset paths from their own directory.** Preview and content-addressed export keep each rule file bound to its own assets, even when files in different directories contain identical text.
