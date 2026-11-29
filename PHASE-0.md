# Phase 0 integration results

Checked 2026-11-01 on macOS, Node 24.16.0. These integration results now support the first working local profile flow; the full product is not complete.

## Observed results

| Area | Observation |
| --- | --- |
| App-owned ChatGPT connection | Actual authorization-code/PKCE flow completed. ID token signature, issuer, audience, expiry, nonce and plan scope validated before storage. No other app's credentials imported. |
| Model discovery | Account-specific SIWC model catalog loaded successfully; selected model gpt-6.1-sol. |
| Streaming inference | Real request completed using the supported public Responses endpoint and the connected ChatGPT plan. |
| Structured output | A real schema-constrained response validated successfully. |
| Native web search | A real provider web-search tool call completed on a public LinkedIn hiring-post query. This proves capability availability for this account/model, not full LinkedIn coverage or active-vacancy verification. |
| Refresh | A real refresh rotated credentials and preserved account/registration identity. Writes are atomic; concurrent refresh is serialized. |
| Built eve runtime | Final end-to-end probe passed: an actual model turn invoked probe_status, context survived a real server restart with store:false, and the completed session closed cleanly. |
| Local route protection | Missing authorization rejected; per-launch secret accepted. |
| Scheduler | An actual tick fired from eve start and persisted a result. That probe intentionally calls no AI. |
| Arbeitnow | One live API page returned 300 records. |
| Himalayas | One live API request returned the requested one-record sample. |
| DOCX editing and PDF rendering | Supplied CV and letter converted with bundled LibreOffice and actual Calibri/Arial fonts. Every final page visually inspected: CV two pages, refined letter one A4 page. Controlled CV subtitle edit changed only the expected region; page two was pixel-identical. Original files and untouched DOCX package parts preserved. |
| Automated checks | 22 offline tests and TypeScript checks pass, including private API access, DOCX parsing, evidence flags, draft review, immutable accepted versions, cancellation, interruption recovery and persistence. Dependency audit reports zero known vulnerabilities. |
| Product profile flow | Real supplied-CV analysis through the React interface completed with quoted evidence and editable search directions. The user has not accepted the profile. Production browser interactions were exercised separately with fictional data and a stubbed model result. |

Machine-readable probe reports are private, ignored files under .data/. Their contents should not be uploaded along with credentials.

## Compatibility findings

- eve's development-only chatgpt() helper is not used. A custom SIWC transport feeds an AI SDK Responses model into eve's documented model interface.
- The live SIWC response sometimes lacks Content-Type despite carrying valid SSE. The adapter normalizes an absent header; it still rejects explicitly incompatible formats and requires response.completed. Empty/JSON/truncated/error streams are not treated as success.
- Unsupported sampling, budget and identifier fields are omitted. Stateful HTTP conversation references fail explicitly rather than silently losing context. System-role input items are converted to developer instructions, and custom tools are grouped into a namespace.
- The installed AI SDK's namespaced tool parsing is covered by a fixture integration test and observed in actual eve tool use.
- The end-delivery reader can end before delivery.settled. Cleanup verifies the canonical session.ended fact instead, and retries controls only while an accepted new session is still starting. The idle cleanup path was verified without AI use.
- Probe session history remains local with explicit default retention, allowing completed-state inspection. CLI telemetry is disabled in the probe launchers.
- The explicit local JavaScript sandbox has no host mounts; default shell/file tools are disabled. No Docker or hosted sandbox service is required for the probe.
- Default renderer font discovery substituted Calibri/Arial. A private fontconfig pointing to this machine's installed Microsoft/system fonts resolved that; final PDFs contain the intended fonts. Other installations must check effective fonts before claiming layout fidelity. Fonts are not bundled or redistributed.

## Remaining gates

1. Implement variable-length document tailoring and overflow checks. The initial controlled DOCX edit/render gate passed; this does not yet prove arbitrary generated content fits the templates. The supplied old letter is a style sample, not verified profile evidence.
2. Configure and check this installation's Adzuna credentials.
3. Establish acceptable automatic discovery for BA and LinkedIn Jobs/Posts. Indexed web search is partial; full-V1 source requirements remain unchanged.
4. Exercise a combined scheduled AI discovery workflow and its budget/failure behavior after discovery tools are implemented.
5. Add OS-keychain storage, tailored document editing/export and application tracking in subsequent phases. Local SQLite storage and the profile UI now work; Windows access controls and the second installation are not yet verified.

No applications, messages, or emails have been sent. No project has been published or deployed remotely.
