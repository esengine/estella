---
section: Fixed
commits:
  - "perf(assets): a write named with its folder is folded into the asset index without walking the project - Windows names the folder of every write, and an indexed folder in a batch made each one a full rescan; a folder named beside files changed in it is now passed over, and only one named alone or never indexed walks"
---
**Writing a file no longer rescans the whole project.** Windows reports the folder of each file written, and the asset index
took any folder in a batch of changes as a move and scanned the whole project again: every terrain bake, model write or save
into an existing folder did. A folder named beside the files changed in it is now passed over and the files are folded in by
name; a folder named alone, or one the index has never seen, is still walked.
