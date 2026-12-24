# Karva

Karva is a local, agentic job-search workspace for Germany. It covers ChatGPT connection, DOCX CV import, AI profile analysis with source evidence, editable search tracks, job discovery, checking jobs against your profile, tailored CV and cover-letter drafts, and application tracking. Karva never sends an application: you do that. See [PLAN.md](PLAN.md) for agreed scope.

Requires Node.js 24+. Local job-source probes do not require ChatGPT credentials. The AI probe requires signing in through this application's own flow; it never imports another application's credentials.

## Open the app

From this directory:

```sh
npm install
npm run dev
```

The launcher opens a private link on `http://127.0.0.1:4173`. `npm run dev -- --no-open` prints the link without opening a browser. `npm start` serves the finished build and rebuilds it by itself when the source changed; `npm run dev` is for development. Each launch changes the workspace access link; use the new launcher link after a restart. `JOB_AGENT_PORT` selects another port. Starting Karva while it is already running reopens the running workspace.

### Mac app for the Dock

`npm run mac:app` builds `Karva.app` into `~/Applications` (it needs Xcode's command-line tools for `swiftc`). Drag it onto the Dock. It is a native Mac app: opening it starts Karva and shows the workspace in its own window (WebKit), with the usual Edit, View and Window menus. Karva's own pages stay in the window; other sites, such as ChatGPT sign-in and help links, open in your default browser, and Settings updates by itself when sign-in finishes. File choosers use the Mac Open panel, and downloads go to Downloads. Closing the window keeps Karva running; click the Dock icon to bring it back, or use Karva → Open in Browser. Quit stops Karva. An app built before Karva could update itself must be rebuilt once. It runs the finished build, not the development server. The app runs this folder's code with the Node.js found at build time, so rebuild it after moving the folder or changing Node versions. The icon source is `design/icon/karva-icon.svg`; `npm run icon` re-renders `macos/Karva.icns` and the web touch icon (it uses Google Chrome through Playwright). `Karva.command` remains a Terminal-based alternative.

In Settings, connect ChatGPT and choose a main model from the list of your account (see [AI models](#ai-models) for the parts). Import a DOCX CV (up to 5 MB), then choose Analyze with AI. Import itself reads the document locally; analysis sends its extracted text to the connected ChatGPT account. Each run has a two-minute timeout (five minutes with the thinking level High), supports cancellation and rejects incomplete output. There is no automatic retry or paid-key fallback.

The resulting profile is a draft. Each fact shows its CV quote; unmatched quotes are flagged. Edit, confirm or exclude facts before accepting the profile. Accepted versions are saved separately and are never overwritten by draft edits. Review questions can be answered or dismissed; answers are stored as facts the user confirmed. Search tracks can be approved, edited, paused or removed; approved and active tracks decide what the job search looks for. Another person's installation starts empty and uses their own files and account.

Profile analysis is a bounded AI SDK structured-output step using the proven SIWC transport. The job search below uses the same transport and runs inside the local server; it does not use the eve runtime.

## Job search

A search needs an accepted profile and at least one approved search track. It runs these steps, one search at a time, and can be cancelled:

1. **Collect** postings from Arbeitnow, Himalayas, Adzuna (with your own keys) and the public job feeds of the companies you follow (Greenhouse, Lever, Ashby, Personio, SmartRecruiters, Recruitee).
2. **Filter** by track, place and age, without AI. The age limit counts for job sites; a company’s own page lists only open jobs, so those stay as long as the page shows them. The same job from several sources is stored once. Your stage, notes and next step are never overwritten. A job that is posted again after you closed it appears as a new one.
3. **Scout** for more companies and posts with ChatGPT web search, at most once per day (Berlin time), unless you switch it off in Settings. The search uses your search tracks, field of study, skills and languages. Results are suggestions to follow or dismiss.
4. **Check** the most relevant postings of your active tracks against your accepted facts, up to the daily limit. Every requirement keeps its quote from the posting; the score is calculated by code.
5. **Write** a CV version and a cover letter for the best new matches, up to the daily limit, or for any job on request. A second request, which can go to another model, checks the text against your facts.

Without ChatGPT, steps 1 and 2 still run. When your plan's limit is reached, the AI steps stop, use nothing of the daily limits and continue in a later search. With “automatic” switched on, Karva searches every hour while it is open and catches up once after the computer slept; without a network it tries again after 2, 5 and 15 minutes. A profile you accept during a search is used from the next step on. An automatic search stops by itself for an update, a CV import, an analysis or signing out; a search you started has to finish or be cancelled first.

Drafts must be approved before they can be downloaded as DOCX. An approved version never changes, including the name and contact lines of the letter: editing it starts a new version. When your profile changed after a version was written, Karva checks its text again and asks you to confirm before you approve it. Your edits keep the warnings about every text you did not change. Moving a job to Applied marks the approved version as submitted.

LinkedIn and Bundesagentur für Arbeit are never read automatically. Open their search links yourself and paste a posting that interests you. Text you paste for a job Karva already knows replaces the old text, and the job is checked again. Karva does not open the address you paste.

Adzuna is optional. Set `JOB_AGENT_ADZUNA_APP_ID` and `JOB_AGENT_ADZUNA_APP_KEY` in the environment that starts Karva; the keys are not stored by Karva.

## AI models

Each part of Karva that asks ChatGPT can have its own model and thinking level. Settings → AI models shows one row per part:

| Part | What it does | Recommended |
|---|---|---|
| CV reader | Reads your CV and finds the facts | GPT-6.2 Sol, High |
| Job check | Compares a job with your profile | GPT-6.1 Terra, Medium |
| Scout | Looks for companies and posts on the web | GPT-6.1 Terra, Medium |
| Writer | Writes your CV version and the letter | GPT-6.2 Sol, High |
| Checker | Reads the texts again and looks for mistakes | GPT-6.1 Terra, High |

- New and existing installations start with the recommended models. Karva looks for them by name in the list of your own account. A part you change keeps your choice; “Use recommended” removes all choices.
- When a model is not in your account's list, the part uses your main model with automatic thinking. Settings shows this, and a search also says it when you had chosen the missing model yourself.
- Thinking levels are Automatic (Karva sends no level), Low, Medium and High.
- When ChatGPT refuses a model or level, Karva names the part and does not try again with other settings. The refused request uses nothing of the daily limits.
- Settings warns you when the writer and the checker use the same model.
- Every job check stores the model that made it, and every document version stores the models that wrote and checked it.
- The list of models is read at most once a day for searches, and again when you open Settings (at most every ten minutes) or after ChatGPT refused a model. The list and your choices are stored in `workspace.sqlite`, not with the credentials.

## Updates

Karva checks this repository's `main` branch on GitHub when it starts and once a day. When there is something new, an Update button appears; Settings lists the changes and installs them, and the Mac app also has Karva → Check for Updates. An update backs up the database to `.data/backups/` (the three newest are kept), moves to exactly the version shown, installs packages and rebuilds the Mac app only if they changed, builds the interface, and must start on an empty workspace before it is used. If any step fails, the previous version comes back. An update cut off by a power loss is undone at the next start by `scripts/recover-update.sh`. Karva does not update a checkout with local changes, unpublished commits or another branch, and `npm run dev` never updates.

## Phase 0 commands

Run from this directory after `npm install`:

```sh
npm run doctor
npm test
npm run typecheck
npm run connect
npm run probe:ai
npm run probe:refresh
npm run probe:capabilities
npm run build:agent
npm run probe:runtime
npm run probe:agent
npm run probe:sources
```

`connect` opens the system browser and uses an available `127.0.0.1` callback port. Complete consent there; do not paste credentials anywhere. `probe:ai` makes one small real AI request using the connected account, and persists its available model selection. Set `JOB_AGENT_MODEL` to select another model from that account's catalog.

`probe:runtime` starts the built eve server briefly on port 2030, verifies protected routes, waits for a real scheduler tick, and stops the server. It calls no model. A successful runtime infrastructure probe does **not** prove live SIWC tool execution inside eve, restart recovery, or scheduled AI use.

`probe:agent` makes a small real agent turn, requires an observed successful tool call, restarts the built server, checks retained context, and closes the test session. `probe:agent -- --close-only` tests idle-session closure without calling a model. `probe:refresh` performs one actual token rotation. `probe:capabilities` makes small structured-output and native web-search requests; these consume the connected user's allowance.

`probe:sources` reads one API page from Arbeitnow and Himalayas. Optional `JOB_AGENT_ADZUNA_APP_ID` and `JOB_AGENT_ADZUNA_APP_KEY` enable the German Adzuna API check. It does not call unofficial BA or LinkedIn scraping endpoints.

## Private local data

Phase 0 stores this app's own credentials under ignored `.data/` with owner-only directory/file permissions on macOS. These files are not encrypted; OS keychain storage and Windows ACL verification remain implementation work. Local eve session history and diagnostics also live under ignored `.eve/`; keep both folders private. Never copy an installation's host identity or credentials to another user's machine. Each person signs in separately.

`workspace.sqlite` stores imported originals, extracted CV text, drafts, immutable accepted versions, analysis activity, jobs, companies, suggestions and document versions. New or dismissed postings without notes or documents are deleted when no source has shown them for 60 days. The server binds only to `127.0.0.1`, checks its exact host, requires a per-launch HttpOnly/SameSite session cookie, and checks the origin of writes. OAuth credentials are never returned to the browser. Keep `.data/` private, and stop the app before making a simple file-copy backup of the database and its SQLite companion files. Backup/restore tooling is not implemented yet.

Concurrent token refresh is serialized, and quitting waits for a running one (at most 30 seconds). Karva removes a `credentials.lock` whose process has stopped. No refresh is retried blindly after an ambiguous network result.

## Remaining gates

- Verify setup on a second independent installation.
- Verify a complete scheduled search with a real ChatGPT account; so far it is tested with stand-ins for ChatGPT and the job sources.
- Resolve BA and LinkedIn automatic discovery; Adzuna needs user credentials.
- Render tailored documents from the real templates and check their layout; PDF export is not implemented. The supplied templates passed the initial edit/render check with actual fonts; private outputs and verification reports are under `.data/documents/`. See [DOCUMENTS.md](DOCUMENTS.md) for generation requirements.

The interface uses native React controls and locally bundled Geist and Oswald fonts. Home supports light and dark modes and displays activity from the local workspace. See [design notes](design/DESIGN.md) for earlier concepts and the current Home design.

Current observations and outstanding gates: [PHASE-0.md](PHASE-0.md).
