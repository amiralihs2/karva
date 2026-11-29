# Karva profile workspace override

This overrides the generated recruitment-directory defaults in MASTER.md. The directory, handwritten fonts, saturated blue ground, cards with shadows and GSAP entrance recommendations do not fit an everyday application workspace.

- Retain the existing Taste app-screen draw: achromatic-ledger, seed 1199432217, no redraw. The user-requested muted-blue palette and Plus Jakarta Sans override the dealt default type/palette, as recorded in design/DESIGN.md.
- Brand: Karva (کاروا), selected by the user. Replace the historical concept wordmark "Job Search" with Karva; retain the route mark and the existing design system.
- Main question: what did AI understand about my experience, and can I trust it?
- Main action on import: Analyze with AI. Main action on review: Accept reviewed profile.
- Face: document-like white working sheet with a cool neutral sidebar, Plus Jakarta Sans actually loaded locally, restrained steel-blue evidence marks.
- Signature: CV → extracted fact → exact source quote → explicit confirmation. The AI process is visible during real work; a spinner is never shown for invented activity.
- Objects: actual imported CV, source text, extracted facts, user corrections, draft, separately accepted profile version, search-track suggestions, account and selected model. Empty accounts contain no sample applicant facts or vanity metrics.
- Concepts: design/concepts/profile-import.png and profile-review.png, built-in ImageGen, 1586×992. Fictional review values exist only in the concept image.
- Native controls: all copy, buttons, navigation, evidence quotes, progress, edit dialogs and forms are React/HTML. No raster concept is shipped as UI.
- Palette: white #FFFFFF main; cool #F8FAFB sidebar/raised surfaces; ink #17212A, muted #59636D, accent #456C8A. Neutral nav selection, primary #1C2832. Flat 1px edges, no resting shadow or gradient.
- Type: locally bundled Plus Jakarta Sans variable; title 30px desktop/24px phone, section18, body14, form13, metadata11–12. The oversized raster concept heading is intentionally normalized for a working app. Same deliberate sizing on controls.
- Geometry: 232px sidebar, 32px canvas gutters at desktop, 16px panel gap; left/right panels at3:2. 8px panels,6px controls. 24px panel padding. At1440:232+32+1144+32=1440, with1128panelwidth+16gap=1144.
- Icons: Lucide outline,1.65px stroke,18px standard, plain file/upload/navigation marks; original route mark at sidebar top. SVG icons remain code-native.
- Copy inventory: My profile; Turn your experience into a search plan.; Start with your CV; Your supplied CV; Use this CV; Drop a CV here, or browse files; DOCX · up to5MB; Analyze with AI; Your profile is a draft until you approve it.; Your AI, with a clear trail; Read your experience; Connect facts to evidence; Suggest suitable roles; Wait for your review; What happens next; A profile you control; Searches shaped around you; Letters in your voice.
- Review copy: Review your AI profile; Check the facts. Keep what fits. Change what doesn’t.; Extracted from your CV; Draft · needs your review; Why this is here; Suggested search directions; Accept reviewed profile; Import another CV.
- Functional extensions beyond raster: fact filters for a real multi-entry CV, exclude/restore controls, cancellation/retry/activity, original text inspection, upload errors and disabled-state explanations. These are required for the review/import workflow, not decorative additions.
- Responsive: sidebar folds to a menu at1050px; 720px and below stacks panels and puts evidence beneath facts. No page-wide horizontal scroll; mobile hit areas remain usable.
- Motion:180ms interaction feedback; spinner only during real AI/file work; active step changes follow server events. Respect prefers-reduced-motion. No automatic page/card entrance choreography.
- Scope: My Applications clearly marked Coming next. Search directions are editable plans, not operational discovery. No invented job records, match scores or submissions.

Settings and search-track screens extend this system with their necessary account/model and editable-preference forms. No additional visual asset family is required.
