# Karva — visual direction

Status: Home ships with ink-teal and orange, light and dark modes, and a single condensed heading. Earlier dashboard and application-board mockups are local references. The design-system notes record the previous profile and import direction.

## Preview artifacts

- `dashboard-taste-v2.png`: action-first dashboard concept.
- `applications-taste-v2.png`: matching application-board concept.
- Generated with built-in ImageGen; final refinement/generation prompts are saved beside these images.
- Concept review: main action queue is prominent; neutral chrome retains the requested light appearance; chart values sum to six sent applications; five board columns contain 2 + 2 + 3 + 2 + 1 = 10 records.
- Remaining implementation work: responsive layouts, real interactions, accessible hit targets, correct action-specific icons, and actual model/source connections. No browser verification has been performed for these raster concepts.

## Constraints

- Original local web app; React/TypeScript implementation planned separately.
- Light, uncluttered, professional; English interface and restrained muted-blue accent.
- Documents and searches support German and English. Germany-focused jobs, internships, and working-student opportunities.
- No company monitoring module in V1. Reed excluded. Source integration feasibility remains separate from visual design.
- Application statuses: Saved, Preparing, Applied, Interview, Offer, Rejected, Withdrawn.
- Sample data is fictional. No model connection or external submission is represented as operational.

## Taste Skill direction

- Skill: design-taste-frontend, app-screen route.
- Style: achromatic-ledger; seed 1199432217; kind workspace; light theme.
- Retained palette and type from the prior brief. No redraw.
- Open-plane shell, 232px labelled sidebar, 32px desktop canvas gutters, 16px component gap.
- Main canvas white; sidebar #F8FAFB; ink #17212A; secondary text #59636D; accent #456C8A.
- Plus Jakarta Sans with system sans fallback; 24px page title, 16px section title, 14px controls/body, 12px metadata. Tabular digits.
- Neutral selected navigation, near-black primary action, blue reserved for the principal data series. Status meaning always has a text label.
- Tight geometry: 8px panels, 6px controls, 4px tags; no shadows on resting panels, no decorative gradients or photography.
- The draw supplied a shell and rules, but no preset overview/list/detail patterns. Layouts below are composed from the app-screen rules.

## Product inventory

1. One local profile owns its CV, search preferences, and application records.
2. The user visits daily to review suitable roles and continue applications.
3. Every application links one role, employer, location, type, posting, status, documents, notes, and next action.
4. Preparing documents does not imply an application was sent.
5. Sent applications retain the reviewed document versions used for submission.
6. Follow-up tasks and interview appointments are user-maintained in this concept.
7. The sample has 10 applications: Saved 2, Preparing 2, Applied 3, Interview 2, Offer 1, Rejected 0, Withdrawn 0.
8. Six sample applications have a sent date, including those now interviewing or holding an offer.
9. Weekly sent counts beginning 2026-10-05 are 1, 2, 2, 1; sum 6.
10. Three sample applications need action today: two document reviews and one follow-up.
11. Two interviews are scheduled; the next is 2026-10-30 at 10:00 Europe/Berlin.
12. The user selected the name "Karva" (کاروا). Historical concept images use the earlier working label "Job Search"; the implemented interface uses Karva.

## Dashboard

- Main question: Which application should I move forward today?
- First finding: "3 applications need your attention."
- Largest region: three actionable application rows with role, employer, next action, and a visible action control.
- Signature element: application rows show the exact document or follow-up action required, rather than generic activity messages.
- Secondary region: next interview and next search, each with its concrete time.
- Small summary: 6 applications sent, 2 interviews, 2 saved. Last 30 days.
- A compact four-week activity chart uses values 1, 2, 2, 1 on a zero-based integer scale; no forecast.
- Recent applications show four rows and link to the full list.

## My Applications

- Main question: Where does each opportunity stand, and what is its next step?
- Board and table are two views of the same records.
- Five visible active-stage columns; Rejected and Withdrawn remain reachable through filters.
- Counts are derived from application records; filtered counts must follow the current filter.
- Cards prioritise title, employer, location/type, and one next action or date.
- Board column headers and card chrome remain neutral. Colour is limited to an actionable time or status signal.
- Choosing a record opens its posting, match analysis, CV/letter versions, notes, history, and follow-up date.
- On narrow screens, use a stage selector and a vertical list instead of shrinking five columns.

## Later implementation checks

- Derive metrics and chart data from records; do not hardcode duplicate totals.
- Keyboard operation and visible focus for navigation, filters, cards, and status changes.
- Status dropdown is an alternative to dragging.
- Empty, loading, error, and disconnected states are required.
- Verify rendered screens at 1440px, 768px, and 390px with the available browser tools.
- These concepts have not undergone browser or interaction testing; no such test is claimed.

## Home design handoff

Home uses “Finish your profile” as the visible `h1` and the only condensed heading. Progress and category counts come from the draft, and each category selects its review queue.

- Make the review card focusable with a visible focus ring. Handle Enter, E, and Right Arrow only when the card itself has focus (`event.target === event.currentTarget`). Keep normal keyboard behavior for buttons, links, and form fields. Mark the shortcut hints with `<kbd>`.
- Show only saved activity. Use the CV import and successful draft completion timestamps and format them in Europe/Berlin. A workspace without a CV can show the empty state.
- Source links open inside Karva at a verified PDF page when one is available. Other imports open at the matching excerpt in the extracted CV text.
- Include Edit tracks, Approve all and individually named approval buttons. Use “Search anyway with draft tracks” for the path that uses those tracks when search is available.

The Opportunities screen and job discovery workflow are upcoming.
