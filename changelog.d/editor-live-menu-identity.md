---
section: Fixed
commits:
  - fix(editor): keep submenu choices stable during live updates
---
**Live menu updates keep the selected branch and keyboard focus on the same choice.** Inserting a new option ahead of an open submenu no longer redirects it to another action. Sequencer uses entity IDs to keep same-named targets distinct.
