---
section: Fixed
commits:
  - fix(editor): refresh material graph dependencies when subgraphs change
---
**Material graphs pick up changes to their subgraphs.** Open parent previews and their node inputs refresh when nested subgraph files change. Preview and save compilation reload dependencies that changed while they were being read.
