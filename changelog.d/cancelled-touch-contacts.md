---
section: Fixed
commits:
  - fix(input): ignore callbacks from cancelled touch contacts
---
**Cancelled touches stop delivering input across platforms.** Web, native, and mini-game hosts share the rules for discarding late events and releasing touch input when a binding is removed.
