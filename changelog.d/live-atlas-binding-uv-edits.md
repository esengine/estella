---
section: Fixed
commits:
  - fix(asset): compose live atlas frames with the latest component UVs
---
**A loading atlas texture keeps UV edits made while it resolves.** Scene loading and live asset assignments share the same frame calculation, and live assignments apply it to the component's current UVs when the handle is published.
