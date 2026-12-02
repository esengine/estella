---
section: Fixed
commits:
  - "fix(editor): the update toast's Download asks on the launcher too"
---
**Download on the "new version available" notice works on the project launcher.** The startup update check can announce a release before any project is open, and Download asks before taking it, but the launcher had nowhere to show that question, so the click appeared to do nothing. It now opens the confirmation there too.
