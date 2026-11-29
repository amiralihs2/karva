# Review notes from Claude on the Development Plan — for Codex

These are review comments on "AI Job Search and Application Assistant — Development Plan". They are **recommendations, not approved decisions**, unless marked as decided. Preserve the agreed product direction (eve, local web app, React/Vite/TS, Node backend, SQLite, the creator's DOCX templates, each user's own ChatGPT plan). Facts below were checked against official docs on 2026-10-28/29; recheck before implementing.

---

## 1. New context: personal use only (decided)

The app is for **two users only: the creator and the creator's girlfriend**. No selling, no distribution, no other users.

**Simplifications this allows:**
- No installers, code signing, Gatekeeper/SmartScreen workarounds or auto-update. Setup is `git clone && npm install && npm start`, done by the creator on both machines.
- No licence, contributor setup or product name needed.
- Drop the "fresh-install walkthrough" release gate, most of Phase 7's release work, and much of the test matrix. Test real usage by the two users, not every edge case.
- No need to remove personal content from templates: **each user can use their own DOCX design.**
- Backup/restore = copy the data folder.
- Redefine the V1 gate as: **"done when both users are using it for real applications."**

**Still important:**
- **Nothing hardcoded to one field.** The two users presumably have different backgrounds; the second user is the real test that profile, tracks and matching are generic.
- **Usage budget** per run (ChatGPT plan usage is limited, see §2).
- **Local server security:** check `Host` and `Origin` headers and require a random per-launch token, so other websites in the same browser cannot call the localhost API.

**Open:** separate computers per user (recommended; matches how SIWC binds a connection to a host) or one shared machine with two profiles.

---

## 2. ChatGPT access via "Sign in with ChatGPT" (verified facts)

- Plan usage is documented for **open-source and locally hosted apps**; paid or remotely hosted apps need OpenAI approval via an interest form. A private, local, non-commercial app for two people fits "locally hosted", so **the code does not need to be published**.
- **Only ChatGPT Plus and Pro** users are eligible. Both users need one. Show this on the connection screen.
- Flow: authorization code + PKCE, system browser, loopback redirect on `127.0.0.1` (docs example `http://127.0.0.1:1455/auth/callback`, do not substitute `localhost`). No client secret. First sign-in uses `client_id=dynamic_agent_client`; persist the issued `client_id`. A per-host `ext_agent_host_id` must be chosen and persisted before first sign-in. Confirm the token grants `chatgpt.tokens.use.direct` before inference. Validate the ID token (JWKS, issuer, audience, expiry, nonce).
- Access token ≈ 1 hour (`expires_in: 3600`). Request `offline_access`; the **refresh token rotates on every refresh**, so exactly one process may refresh and persist tokens (single writer). Store credentials owner-only, never log them.
- Endpoint: `POST https://api.openai.com/v1/responses`. Model list from `GET /v1/models` with the access token (use entries with `visibility: list`).
- **Request restrictions:** `store: false` and `stream: true` required. No explicit `system` role items (use `instructions`/developer messages). Unsupported: `background`, `conversation`, `max_output_tokens`, `max_tool_calls`, `metadata`, `moderation`, `prompt`, `prompt_cache_retention`, `safety_identifier`, `temperature`, `top_p`, `top_logprobs`, `truncation`, `user`. Do not use `previous_response_id` over HTTP; send needed history in `input`.
- Supported: function/custom tools; web search (subject to model and account policy); text/image/file input when the model accepts it. Not supported: Files API upload, file search, Code Interpreter, image generation, hosted MCP, `tool_search`.
- **Structured outputs (`text.format` json_schema) are not documented** → test in Phase 0. Fallback: use function-call arguments as the schema and validate with zod + retry.
- Usage counts against the user's Work/Codex allowance (shared with their own Codex use). Users can set a weekly cap per app. Limit errors can arrive mid-stream as `response.failed` (`subscription_sharing_usage_limit_exceeded`, `subscription_sharing_usage_unavailable`). There is **never a fallback to other billing** — consistent with the "no developer key" rule. Only treat a call as successful after `response.completed`.

Docs: https://developers.openai.com/siwc/token-sharing-open-source , .../sign-in , .../preview-limitations , .../models-and-inference

---

## 3. eve + SIWC: make Phase 0 decisive

The plan correctly notes eve's `chatgpt()` helper "cannot run in a deployment". Plausible route: eve accepts any AI SDK model instance (`EveLanguageModel`). Build an OpenAI Responses model with a **custom `fetch`** that injects the SIWC access token, forces `store:false`/`stream:true`, and strips unsupported fields.

Phase 0 must answer:
1. Does eve ever make **non-streaming** calls (e.g. object generation)? Forcing `stream:true` under them breaks parsing.
2. Does eve send `temperature`, `max_output_tokens`, `metadata` or `previous_response_id`? Stripping `previous_response_id` breaks multi-turn state.
3. Do eve's durable steps work with `store:false` (nothing stored server-side)?
4. Do schedules fire under local `eve start` (Nitro task runner), with token refresh done by a single process? (`eve dev` never fires schedules on cadence.)
5. Can eve itself be the backend, so the launcher runs **one process**, not backend + eve?
6. Is the SIWC callback port fixed? `1455` is also used by Codex CLI → possible clash.

**Decide the fallback now:** if Phase 0 fails, use a thin custom Responses client (tool loop, schema validation) + `node-cron`. At two users this is a small amount of work.

General design note: most of the pipeline is a **workflow** (extract profile → propose tracks → triage → score → tailor), each a single schema-bound call. Use agent loops only where they help.

---

## 4. Job sources and terms of use

**Correction to Claude's earlier review:** Claude first called the unofficial BA API "essential" and suggested a LinkedIn "clipper" extension. Both conflict with the sources' terms:

- **Bundesagentur für Arbeit**, Nutzungsbedingungen §2a(3): prohibits robots/web spiders, using interfaces contrary to the BA's intended purpose, and reading content for data collection. Only official interface (HR-BA-XML) is for contracted partners. No personal-use exception. Unofficial API: `rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v6/jobs`, header `X-API-Key: jobboerse-jobsuche`, `angebotsart=34` = Praktikum/Trainee, no Werkstudent code (use keyword).
  - Practical risk at a few searches/day from personal machines is low, but it is still a terms breach and can break without notice. **Open decision for the creator: accept this risk or not.** Alternative: generated BA Jobsuche links in the daily checklist (§5 Layer 4), and measure in Phase 0 how much BA-type coverage Adzuna/Arbeitnow already provide.
- **LinkedIn**, User Agreement §8.2: prohibits scripts, crawlers, **browser plugins/add-ons** that scrape, and unauthorized automated access. No public keyword search API (Posts API manages your own/org posts). **Recommendation: no automation of LinkedIn accounts**; LinkedIn detects automation and a restricted account mid job search is costly. Use the four-layer plan in §5.

| Source | Recommendation |
|---|---|
| Arbeitnow | Automatic, public API, attribution required |
| Adzuna | Automatic, Germany endpoint, each user registers own free key |
| Himalayas | Automatic, remote jobs only; free key 60 req/min, 10k/day; keep original apply link, show source link, remove expired jobs, don't redistribute |
| Bundesagentur für Arbeit | Creator decides (see above) |
| LinkedIn Jobs + Posts | §5 four-layer plan |
| Reed | Excluded (UK) — already agreed |
| Company career pages / ATS feeds (Personio, Greenhouse, Lever, SmartRecruiters, Ashby) | After V1 for monitoring, but used in §5 Layer 2 for enrichment |

Remove "automatic discovery from all agreed sources" as a release blocker; replace with "every agreed source has a working path: automatic where permitted, user-initiated where not".

---

## 5. LinkedIn strategy (recommended)

**Layer 1 — LinkedIn job alert emails (automatic, main channel for jobs).**
- For each search track, the app generates a LinkedIn job search URL (keywords, Germany, past 24h, job type). User opens it once and clicks "Set alert" (daily). ~5 min per user. Re-suggest alerts when tracks change.
- Example parameters (verify current names): `https://www.linkedin.com/jobs/search/?keywords=...&geoId=101282230&f_TPR=r86400&f_JT=I` (internship), `f_E=1,2` (internship/entry level).
- A Gmail/Outlook filter labels alerts `LinkedIn Alerts`. The app reads **only that label** via IMAP with an app password stored in the OS keychain. Parse title, company, location, job ID (deterministic parser, LLM fallback). Feed into dedupe + matching.
- This reads the user's own mailbox; it does not access LinkedIn's services.
- **Open:** which email provider each user uses (Gmail vs Outlook setup differs).

**Layer 2 — Enrich outside LinkedIn (automatic).** Alert emails have no full description. For each alert job: match against Adzuna/Arbeitnow results and merge; else find the posting on the employer's career site/ATS feed and fetch the description there; else mark **"Needs description"** with an "Open on LinkedIn" button → user pastes text (Layer 4). Applying via the company site is often better than Easy Apply.

**Layer 3 — "We're hiring" posts via web search (automatic, partial).** Generate queries from the user's search recipes, e.g. `site:linkedin.com/posts ("wir suchen" OR "we're hiring") Werkstudent "Data Science"`, and run them through the OpenAI **web_search tool on the user's ChatGPT plan** (verify availability in Phase 0). Results become **Leads**: classify hiring post vs job seeker vs irrelevant; extract company, role, contact person, application route; mark unknowns; separate publication vs discovery date. Coverage is incomplete and delayed by days — a bonus feed, not complete coverage.

**Layer 4 — Daily 10-minute LinkedIn round (assisted manual).** A "Today on LinkedIn" checklist of generated links: job searches not covered by alerts, and post searches sorted by latest, past 24h, in German and English (e.g. `https://www.linkedin.com/search/results/content/?keywords=...&datePosted="past-24h"&sortBy="date_posted"` — verify). The user browses normally and pastes URL + text into a **Quick Import** box; AI classifies and extracts, computes fit, and for posts drafts a short message/comment for the user to send manually. Tip for users: follow target companies, #hiring, #werkstudent, and relevant recruiters.

**Not recommended:** logged-in browser automation (Playwright etc.) with the user's LinkedIn session.

**Plan impact:** Quick Import (needed in Phase 3 anyway) comes first; Phase 4 adds an Email Import source, a `Lead` record type, and the daily checklist. Defer heavy LinkedIn Posts classification beyond what Layers 3–4 need.

---

## 6. DOCX templates + LibreOffice

- **Fonts:** if templates use Calibri/Aptos, LibreOffice substitutes them on machines without them and line breaks shift. Use open fonts that can be bundled (e.g. Inter, Source Sans) and embed fonts in exports.
- **Variable-length content:** design templates with repeatable blocks (per experience entry, per bullet) using e.g. docxtemplater. Avoid fixed-height table cells and text boxes.
- **Page limits:** render to PDF, count pages automatically; if over target, ask the AI to shorten.
- **Authority:** the LibreOffice PDF is the final document; the DOCX is editable but won't paginate identically in Word.
- **Dependency:** LibreOffice ≈ 350 MB; check for it in the Phase 1 launcher, not Phase 7.
- Every generated claim must trace to a verified profile fact; show changes as a diff with accept/edit/undo.

---

## 7. Smaller items

- Move the **contextual AI assistant** from Phase 2 to after Phase 3 (scope creep).
- "Configurable workload limits" must include a **usage budget per run**.
- Matching funnel to protect quota: (1) rules, no AI — location, language, job type, seen/applied, dedupe by normalised company + title + city; (2) quick AI triage on titles/snippets in batches; (3) full fit analysis for top N only.
- Ask for eligibility facts (work authorization, student status) rather than inferring — already in plan, keep.

---

## 8. Suggested trimmed phase order

1. **Phase 0:** SIWC + eve (the six checks in §3, including web_search and structured output) and one DOCX → PDF test with the creator's CV.
2. Profile → search tracks, tested on **both** users' CVs.
3. One real application from a pasted job posting (Quick Import) through to exported DOCX + PDF.
4. Automatic sources: Arbeitnow, Adzuna, Himalayas (+ BA if the creator accepts the risk); LinkedIn via alert emails, enrichment, web search leads, and the daily checklist.
5. My Applications tracker.
6. Daily schedule (Europe/Berlin, one catch-up, no overlap).
7. Polish what the two users actually find annoying.

---

## 9. Open decisions for the creator

1. Accept the BA terms risk for automatic discovery, or use generated links only?
2. Separate computers per user, or one machine with two profiles?
3. Email provider per user for LinkedIn alert import (Gmail / Outlook)?
4. Confirm the redefined V1 gate ("both users use it for real applications") and removal of "automatic discovery from all sources" as a blocker.

Sources: OpenAI SIWC docs (developers.openai.com/siwc), OpenAI help article 20001542, eve docs (eve.dev/docs/agent-config, /schedules, /getting-started), BA Nutzungsbedingungen (arbeitsagentur.de/nutzungsbedingungen), LinkedIn User Agreement §8.2, bundesAPI/jobsuche-api on GitHub, Himalayas API (himalayas.app/api).
