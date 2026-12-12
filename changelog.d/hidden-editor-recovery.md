---
section: Fixed
commits:
  - fix(editor): an editor run hidden for an agent keeps unsaved copies from an earlier session without asking - the recovery question covered the window every capture reads and no one was there to answer it
---
**An editor run hidden for an agent no longer stops on the recovery question.** Unsaved copies from an earlier session are kept without asking (File > Recover Copies still offers them), so the dialog no longer covers every capture with no one there to answer it.
