---
section: Fixed
commits:
  - fix(asset): rebuild live asset changes as one dependency batch
  - fix(editor): reload changed assets as one dependency batch
---
**Batched asset edits rebuild shared dependencies once.** Saving or importing several files together now refreshes live assets in dependency order and keeps the previous drawable resources until their replacements are ready.
