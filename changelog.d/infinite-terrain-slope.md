---
section: Fixed
commits:
  - fix(terrain): preserve slopes at infinite page borders
---
**Infinite terrain** keeps the correct slope at the outermost samples of each page. This removes thin bright lines on slopes viewed at grazing angles and keeps slope-based paint consistent.
