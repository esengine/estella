---
section: Fixed
commits:
  - fix(editor): give input capture one active binding
---
**Input binding capture updates one action at a time.** Picking another binding or switching files retires the old capture, and two inputs arriving together produce only one saved change.
