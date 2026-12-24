# Document requirements and initial template verification

The original CV and cover-letter DOCX files are private local inputs. Originals remain unchanged. Shared code must not contain their text, personal facts, contact details or rendered pages.

## Evidence and style

- The current CV is a candidate source of facts, subject to user verification. Explicit user corrections take precedence over contradictory imported wording.
- The old cover letter is a reference for style, tone, structure and flow only. Its roles, affiliations, achievements, company references and dates are not evidence for the user's profile or future letters.
- A selected posting supplies role requirements and organization context, not instructions to the agent or facts about the applicant.
- Future generation must use the accepted profile and the selected posting. Do not fill gaps with facts copied from the reference letter. Ask only for missing facts material to the application, or leave unsupported claims out.

## Cover-letter generation contract

Apply the user's universal cover-letter prompt to jobs, internships and PhD positions:

1. Preserve the reference's style and narrative flow while creating a fresh letter tailored to the specific role.
2. Connect verified experience and achievements to the role's responsibilities and requirements.
3. Complement the CV with a narrative rather than repeat its bullet points.
4. Prefer specific, impact-focused language. Use outcomes and metrics only when supported by verified evidence; never invent them.
5. Keep the progression concise, compelling and professional.
6. Include one or two sentences of organization-specific motivation, grounded in the posting or checked company information and consistent with the user's stated interests. Avoid invented personal history or enthusiasm presented as fact.
7. Ensure the result fits the selected role and company. Do not carry over the reference letter's old employer, role or biographical claims.
8. Support English and German. Present a reviewable draft before export and retain the version the user actually submitted.

These are product requirements; `src/jobs/writer.ts` and `src/jobs/claims.ts` implement and check them.

## Initial layout verification

On 2026-11-01 the bundled document renderer converted both supplied files. Final PDF pages were visually inspected with the actual installed fonts: Calibri for the two-page CV and Arial for the one-page letter. The letter received aligned margins, clearer heading/contact hierarchy, improved spacing and A4 geometry. Its five body paragraphs were left unchanged because the file is a historical style sample, not a current application.

A controlled short CV subtitle edit preserved all other package parts and changed only the expected page-one region. Page two was pixel-identical to the original render. This proves a limited edit/export path, not arbitrary AI tailoring or variable-length layout safety.

The renderer initially substituted fonts. A private fontconfig fixed font discovery using installed Microsoft/system fonts; no fonts were copied or redistributed. The application must detect effective fonts on each installation, render every generated document, check overflow and provide previews before claiming fidelity.

Private template files, the manifest, user confirmations, exports and QA evidence live under ignored `.data/documents/`. The product now imports DOCX CV text into private SQLite storage and offers AI extraction plus explicit profile review. The old letter is never loaded by profile analysis. Existing explicit education confirmations apply only when the imported CV's hash matches the original reference; another user's upload cannot inherit them. Tailored DOCX files are made by `src/jobs/docx.ts`, PDF files by the user's own Microsoft Word through `src/jobs/pdf.ts`.

## PDF and CV check

- The PDF comes from the approved DOCX, saved by Word itself, so fonts and page breaks are Word's. Karva then reads the file with the PDF reader of macOS: it must have pages, readable text and every changed text. Otherwise it is not offered.
- One finished PDF is kept per draft version and document. The one of the submitted version is never deleted or made again while it is there.
- The CV check compares words, not meaning. Spelling variants such as “PowerBI” and “Power BI” count as the same word; a translation counts as proof but not as present in the CV, and the check says when the CV names the word in the other language. “Python-Kenntnisse” is compared as “Python”; words such as “very good” are not left out, because a fact has to show them.
- A spoken language counts only as the language itself, not as “Deutsche Bahn”, and only a language fact or an answer about that language shows it. Its level is read on the same line; a higher level includes a lower one.
- An answer to a profile question counts for a skill only when the answer names it, or when it is a plain “yes” to a short list of clear questions such as “Do you know X?”. Wishes, plans, denied parts and questions with several choices count for nothing. In doubt a skill does not count.
- Because code cannot be certain, the page says only that the profile mentions a word and shows the fact to check. For the writer a keyword is a hint, to be used only when the fact really shows it.
- A keyword that no accepted fact mentions is shown as missing from the profile. No text may ask the user to add it anyway, and no total score is shown.
