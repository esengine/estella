---
section: Fixed
commits:
  - fix(input): discard pending character actions when the host cancels input
---
**Returning to a game no longer triggers a cancelled dodge, jump or dash.** After focus loss or app suspension, third-person and keyboard-driven 2D platformer controllers discard pending input while accepting fresh presses on resume. Game-driven 2D characters keep their commands.
