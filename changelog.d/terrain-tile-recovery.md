---
section: Fixed
commits:
  - fix(terrain): refresh pages after a missing tile recovers
---
**A terrain tile can regain its detail when its missing asset is restored.** A source change retries the failed tile, and a successful read refreshes the affected render pages and height-dependent geometry without reloading other tiles.
