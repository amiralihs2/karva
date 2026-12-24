# Karva

Updated 2026-12-24. Phase 0 proofs, the profile flow and the first job-search pipeline are implemented; earlier dashboard/board images remain concepts.

## Confirmed direction

- An original, agentic local web app for personal use. Maximize useful automation; personal use simplifies distribution, not AI capability.
- English UI, English/German discovery and documents; Germany-focused jobs, internships and working-student roles. Role suggestions derive from each user's CV.
- React/Vite/TypeScript frontend, local Node.js backend, eve agent runtime, SQLite and private local files. Default to one user per installation; shared-machine profile switching is not implemented yet.
- Each user connects their own eligible ChatGPT account using the supported SIWC flow. No shared API key, automatic paid fallback, or reuse of credentials belonging to Codex/other apps.
- AI proposes searches, searches on demand/on schedule, investigates results, deduplicates, ranks and explains matches. Documents are tailored when the user selects a job; Karva may also prepare drafts for a few of the best new matches per day (a setting, 0 switches it off). User reviews, approves and submits.
- Verified profile changes require acceptance. Contextual assistance stays grounded in the current profile/opportunity/document.
- One shared CV design and one shared cover-letter design based on the supplied DOCX files; preserve the CV design and use the lightly refined letter layout. Export editable DOCX plus PDF. The old letter is a style reference only; its biographical claims must not enter the profile.
- Cover letters follow the reference's tone, structure and flow while tailoring the narrative to the selected role and organization. Use verified evidence, specific impact, a concise progression and grounded motivation; complement the CV rather than repeat it. See DOCUMENTS.md.
- My Applications: Saved, Preparing, Applied, Interview, Offer, Rejected, Withdrawn; retain submitted document versions, notes, next actions and history.
- Sources: Arbeitnow, Adzuna, Himalayas, BA, LinkedIn Jobs and Posts. Reed excluded. Automatic discovery from every agreed source remains a full-V1 release requirement until the user changes it.
- Company monitoring and Chrome form assistance follow the core V1. No outreach or application submission by the agent.
- Polished, light, professional UI with visible AI activity, evidence connections, document previews and meaningful motion. Use UI/UX Pro Max and Taste Skill when building the frontend.
- Source code was agreed open-source earlier; two-person use does not itself authorize publishing files or change that decision. Package remains private to avoid accidental npm publication.

## Sequence

0. Prove supported SIWC inference inside eve's built runtime, tool calls, refresh, restart and scheduling; test source access; test actual DOCX fidelity.
1. Local launcher, storage, session protection, account connection and settings.
2. CV import, verified profile and editable search recipes, tested with both users.
3. One real posting through match analysis, reviewed tailored DOCX/PDF, and saved application.
4. Automatic discovery, LinkedIn hiring-post classification, deduplication and explainable prioritization.
5. Complete application board/table, immutable submitted versions and follow-ups.
6. Europe/Berlin daily scheduling, one catch-up, no overlap, cancellation and live run reports.
7. Visual refinement, meaningful accessibility/flow tests, macOS/Windows setup and consistent backup/restore.

## Job-search pipeline

One local pipeline: collect → filter → scout → match → write. It runs on demand, or hourly while Karva is open when the user switches that on, with one catch-up after sleep and never two at once.

- **Sources that run automatically:** Arbeitnow, Himalayas, Adzuna and Jooble (user's own keys), public company job feeds (Greenhouse, Lever, Ashby, Personio, SmartRecruiters, Recruitee) from a company list the user can change, and a fixed, checked list of career sites and job platforms (`src/jobs/feeds/registry.ts`).
- **Career sites:** only where robots.txt allows the address and no terms were found that forbid private automatic reading. Slow, one request at a time per host or shared server, 6 to 12 hours between readings (also after a change of the tracks), a day's pause after a refusal. Users cannot add hosts.
- **Not built, because terms or robots.txt forbid it or it is undecided:** Bundesagentur, EURES, Indeed, StepStone, XING, WeAreDevelopers, SAP, Siemens, Siemens Energy, Siemens Healthineers, Absolventa, Stellenwerk, academics.de, Workday sites, DKFZ, Klinikum rechts der Isar, Klinikum Nürnberg.
- **Open decision:** SmartRecruiters is connected, but its robots.txt forbids reading the job API while its documentation calls it public. No new companies there until the user decides.
- **LinkedIn and Bundesagentur:** no automatic access. Karva offers search links the user opens and accepts pasted postings. This is a stopgap; the open source requirement above is unchanged.
- **Scout:** ChatGPT web search finds companies and posts, at most once per Berlin day; a setting switches it off. The user follows or dismisses them.
- **PDF:** made by the user's own Microsoft Word on a Mac, only from approved versions; no other converter, because the layout must stay exact.
- **CV check:** keywords of the posting in the CV before and after tailoring, proof only from accepted facts, and what in the file stops hiring programs. No invented ATS score, no advice to add unproven words.
- **Limits:** postings checked and drafts written per day are settings. A reached ChatGPT limit pauses the AI steps, not the search.
- **Grounding:** requirements quote the posting, proof comes only from accepted facts, code calculates the score, and rules plus a second model request check every draft. Drafts written before a profile change are checked again and need a confirmation. Drafts are downloadable only after approval; approved versions are immutable and the submitted one is recorded.

## Phase 0 gates

- The built eve runtime must work with the supported SIWC Responses endpoint. eve's development-only ChatGPT helper is not sufficient evidence.
- Verify streaming completion, schema/tool behavior, unsupported request fields and state replay; never count partial streams as success.
- Record API/source observations separately from official terms and account eligibility. A public endpoint responding does not prove permission, coverage or long-term reliability.
- BA and LinkedIn automatic access are unresolved; do not silently replace the requirement with manual import. LinkedIn emails, indexed web leads and guided searches are proposals, not accepted scope changes.
- Do not obtain app credentials from another tool's account store. User authentication happens through this app's own sign-in flow.
- No claims of document fidelity before the actual CV and cover-letter DOCX files are rendered and visually reviewed.

## Status

The app's own ChatGPT connection is verified. Live streaming inference, structured output, native web search, refresh-token rotation, built eve tool execution and restart context recovery have been observed successfully. Built-runtime route protection and an actual scheduler tick also passed.

The supplied documents passed a controlled DOCX-edit/render check with their original fonts and visual inspection of every final page. The CV design is preserved; the cover-letter sample has a lightly refined one-page layout. Full variable-length tailoring remains implementation work.

The local React/Vite interface now supports account/model settings, DOCX import, real AI profile extraction, quoted evidence, explicit fact confirmation/correction/exclusion, versioned acceptance and editable search-track preferences. A real supplied-CV analysis completed successfully; the resulting profile remains a draft for the user to review. Automated persistence/access tests and production-browser interaction checks use separate fictional data. The job search, job checks, document drafts, application tracking and hourly schedule are built and covered by tests with invented people and stand-ins for ChatGPT and the job sources; a full search with a real account, and the layout of documents made from the real templates, still have to be checked. OS-keychain credentials, the second user's setup and automatic BA/LinkedIn discovery remain unfinished. PDF export through Microsoft Word and the CV check are built and tested with invented documents, not yet with the real templates. Adzuna and Jooble need the user's own keys; Jooble is not yet tested with a real one. See PHASE-0.md for integration evidence and limits.
