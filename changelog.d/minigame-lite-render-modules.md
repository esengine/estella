---
section: Fixed
commits:
  - fix(export): retain mini-game runtime support for render modules
---
**Mini-game exports preserve the project's rendering features and display colors.** The exporter selects the full runtime when effects, water, or tilemaps need its support, or when linear rendering or tone mapping needs its output pass.
