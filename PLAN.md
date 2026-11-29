# Karva

Updated 2026-11-01. Phase 0 proofs and the first working profile flow are implemented; earlier dashboard/board images remain concepts.

## Confirmed direction

- An original, agentic local web app for personal use. Maximize useful automation; personal use simplifies distribution, not AI capability.
- English UI, English/German discovery and documents; Germany-focused jobs, internships and working-student roles. Role suggestions derive from each user's CV.
- React/Vite/TypeScript frontend, local Node.js backend, eve agent runtime, SQLite and private local files. Default to one user per installation; shared-machine profile switching is not implemented yet.
- Each user connects their own eligible ChatGPT account using the supported SIWC flow. No shared API key, automatic paid fallback, or reuse of credentials belonging to Codex/other apps.
- AI proposes searches, searches on demand/on schedule, investigates results, deduplicates, ranks and explains matches. Documents are tailored after the user selects a job. User reviews and submits.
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

The local React/Vite interface now supports account/model settings, DOCX import, real AI profile extraction, quoted evidence, explicit fact confirmation/correction/exclusion, versioned acceptance and editable search-track preferences. A real supplied-CV analysis completed successfully; the resulting profile remains a draft for the user to review. Automated persistence/access tests and production-browser interaction checks use separate fictional data. OS-keychain credentials, the second user's setup, full source discovery, tailored application generation, the applications board and scheduled AI workflows remain unfinished. Adzuna credentials and supported BA/LinkedIn discovery coverage remain unresolved. See PHASE-0.md for integration evidence and limits.
