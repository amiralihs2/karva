@AGENTS.md

## Claude-specific notes

- The shared rules above apply in full; this file only adds Claude Code details.
- Lead, UI builder, Reviewer A and Researcher run on Claude. Use the model and effort from the team table; don't raise effort above `high`.
- Don't spawn subagents or workflows for routine tasks; the team already splits the work. Reviewer A may use one independent verification pass for a large diff.
- For UI work, check the screen in a browser yourself before handing off: run the app from your task's worktree (its own empty `.data/` and port), then open the printed link. If you ever run it from the main checkout, it shows the user's real workspace: look only, never confirm, edit or delete anything there.
