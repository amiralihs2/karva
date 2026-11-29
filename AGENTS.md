# Karva — rules for every agent

Karva is a private, local job-search workspace for two people in Germany: CV → verified profile → search tracks → opportunities → tailored documents → application tracking. It runs on `127.0.0.1` and uses each user's own ChatGPT plan (Sign in with ChatGPT). These rules apply to every bot (Codex reads this file; Claude reads it through `CLAUDE.md`).

## Read before working

- `PLAN.md`: agreed scope, sequence and open decisions. It wins over anything here about product scope.
- `README.md`: commands, data locations, security model.
- `design/theme/karva-theme-spec.md` with `design/theme/karva-theme-modern.html`: required for any UI work.
- `DOCUMENTS.md`: CV and cover-letter rules.
- `design/theme/codex-handover.md`: background on sources, LinkedIn and architecture (recommendations, not decisions).

Read only what your task needs; don't paste these files into chat.

## Commands

Node 24+. From the repo root:

- `npm test`: unit and server tests (`node:test`, files in `test/`)
- `npm run typecheck`: server and web
- `npm run build`: production web build
- `npm run dev -- --no-open`: local app; prints a one-time link on `http://127.0.0.1:4173`

The `probe:*`, `connect` and `start:agent` scripts call real accounts or services. Run them only when the Lead asks and the human has approved.

## Team

| Bot (OpenMausBot name) | Model · reasoning | Role |
|---|---|---|
| Lead — **Rayis (Lead)** (Chief) | Claude Sonnet 5.5 · medium (high for phase planning) | Turns the human's goal into a spec and task list, assigns tasks, integrates, reports |
| Backend builder — **Aachaar (Backend)** | Codex GPT-6.2 Sol · medium (high for hard tasks) | `src/`, data model, API, source adapters, tests |
| UI builder — **Rang (UI)** | Claude Sonnet 5.5 · medium | `web/` screens and styles, following the theme spec |
| Reviewer A — **Joghd (BE review)** | Claude Opus 5.5 · high | Reviews Codex-written changes |
| Reviewer B — **Irad (UI review)** | Codex GPT-6.2 Sol · high | Reviews Claude-written changes |
| QA — **Aks (QA)** | Codex GPT-6.1 Terra · medium | Tests, typecheck, screenshots (light, dark, 375px) |
| Researcher — **Moosh (Research)** | Claude Haiku 5.5 · medium | Source APIs, terms of use, limits; only when asked |

Never use `max` or `ultra` reasoning.

## Workflow

1. **Plan.** The Lead writes a short spec: goal, scope, files, acceptance checks, and one task per builder. **The human approves it before work starts.**
2. **Build.** Each task gets its own branch `feat/<task>` in its own git worktree inside the repo (`git worktree add .worktrees/<task> -b feat/<task>`; `.worktrees/` is git-ignored). Two active tasks never edit the same files. If they must, the Lead orders them. In a new worktree run `npm install`. The app there starts with its own empty `.data/`, never the user's real one. Give each worktree its own port, e.g. `JOB_AGENT_PORT=4174 npm run dev -- --no-open`.
3. **Review.** The reviewer from the other model family checks `git diff main...feat/<task>` against the spec. At most two fix rounds; then the Lead decides.
4. **QA.** Run `npm test` and `npm run typecheck`; for UI changes, screenshot the affected screens in light, dark and at 375px width and compare with the theme spec.
5. **Report.** The Lead summarises what changed, what was verified and what is left. **The human approves the merge.**

Agents never merge into `main`, push, open pull requests, delete branches or rewrite history. The human does that, or tells the Lead to.

## Handoff format

End every turn that hands work on with:

```
Task: <name> · Branch: feat/<task>
Changed: <files, one line each>
Verified: <tests/typecheck/screenshots, with results>
Open: <anything unfinished or uncertain>
Next: <which bot, doing what>
```

Hand over this summary, not the transcript.

## Hard rules

- **Private data:** never read, copy, print or modify `.data/` or `.eve/`. They hold real CVs, profiles and OAuth credentials. Tests use `test/fixtures/` and invented people only, never real CV content.
- **AI access:** only the user's ChatGPT plan through the existing SIWC transport (`src/transport.ts`, `src/siwc.ts`). No API keys, no paid fallback, no credentials taken from other tools. Never log tokens or request bodies.
- **Grounding:** profile facts, matches and documents use verified profile evidence only. Never invent degrees, dates, skills, employers, metrics or language levels. Show uncertainty instead of guessing.
- **Sources:** Bundesagentur für Arbeit and LinkedIn automatic access is unresolved in `PLAN.md`. Don't build scraping, logged-in browser automation or unofficial-endpoint crawlers for them without the human's explicit decision.
- **Security:** keep the existing protections (127.0.0.1 binding, exact host check, per-launch session cookie, origin checks on writes). Don't weaken them to make something work.
- **Scope:** no outreach, no application submission, no publishing code or packages. The human submits applications.

## Code conventions

- TypeScript throughout. Schemas live in `src/domain.ts` (zod). Server logic in `src/`, React UI in `web/`.
- Put pure, testable logic in `src/*.ts` and add `node:test` tests in `test/` for new behaviour and every bug fix.
- Match the surrounding code: dense, few comments (only for non-obvious reasons), no new dependencies unless the spec says so.
- UI: tokens from the theme spec only (no raw colours, sizes or radii), keyboard accessible, `prefers-reduced-motion` respected, no horizontal scroll at 375px.
- The model call is strict structured output: new extraction fields are required (use empty arrays or strings), not optional.

## Definition of done

`npm test` and `npm run typecheck` pass; new behaviour has tests; UI changes have light, dark and 375px screenshots; the reviewer from the other model family has approved; the handoff summary is posted.

## Keep usage low

Reply only when @mentioned. Review diffs, not the whole repo. Read only the files a task needs. Keep messages short. Schedules stay paused unless the human turns them on.
