---
section: Fixed
commits:
  - fix(streaming): remember removed game components across cell reloads
---
**Streamed cells remember game components removed during play.** A component stays removed after the cell returns, including after a save is reopened. Re-adding the component restores it, and new components authored in a later scene update still load.
