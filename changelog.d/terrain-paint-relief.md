---
section: Fixed
commits:
  - fix(terrain): preserve relief across paint sampling cutoffs
---
**Flat terrain no longer develops a false ridge where a layer fades out.** The built-in terrain shader now redistributes the weight of skipped texture samples before calculating colour and relief, keeping equally bright layers level across painted boundaries.
