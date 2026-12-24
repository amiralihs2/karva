import type { WritingPrompt } from './types.ts';

const cv = `Adapt my CV to this job. Keep it my CV: same sections, same order, same layout.

What to change
- Read the tasks and requirements of the job first. Then find the lines of my CV that prove I can do them.
- Rewrite only lines where a better wording helps this application. Leave good lines alone. Four to eight changed lines are usually enough.
- Put the part that matters for this job at the start of the line.
- Use the job's own word for a tool or method when it means the same thing as in my CV. If it is not the same, keep my word.
- In skill lines, move the skills this job needs to the front. Do not add skills.
- Suggest removing a line only when it says nothing useful for this job and the page needs the space.

How to write a line
- Start with a strong verb: built, analysed, automated, tested (German: entwickelt, analysiert, automatisiert, getestet).
- Say what I did, with which tool or method, and what came out of it. Give a result or a number only if my profile contains it.
- One idea per line, about as long as before, so the page layout stays the same.
- If a line starts with a label such as "Python:" or "Tools:", keep the label.
- Write in the language of the CV line you change, unless the whole CV is being written in another language.

Tone
- Factual and precise. No "highly motivated", "passionate", "team player" or "excellent communication skills". Show it with an example or leave it out.
- I am a student. Course work, projects and my thesis count as real experience, but name them as what they are.
- If my studies are not finished, say so.`;

const letter = `Write a one-page cover letter for this job, internship, working student position or PhD position. It should sound like a thoughtful student or graduate who read the posting carefully.

Structure
1. Opening (2–3 sentences): name the position and give the strongest reason why I fit. Start with substance, not with "I am writing to apply" or "hiermit bewerbe ich mich".
2. Experience (one or two paragraphs): choose the one or two experiences that fit the main tasks best. Tell the short story behind them: the problem, what I did, how, and what came out of it. Connect each one to a task in the posting. Do not repeat my CV line by line.
3. Motivation (1–2 sentences): why this organisation and this work. Refer to something concrete in the posting, such as the product, the data, the research topic or the way the team works. No general praise.
4. Closing (1–2 sentences): what I would like to contribute and that I look forward to a conversation.

Length: 250 to 330 words in total, four or five short paragraphs.

Style
- Clear, warm and professional. Short, active sentences with specific nouns and verbs.
- Use numbers and results only when my profile contains them.
- Avoid empty phrases: "passionate", "perfect fit", "dynamic environment", "ever since I was a child", "leidenschaftlich", "hoch motiviert", "mit großem Interesse".
- Do not start every sentence with "I" or "Ich".
- If I lack something important, do not hide it behind big words. Write about what I can really show. If it helps, name the gap in half a sentence and say what I would build on.
- If I am still studying, say so naturally and connect my studies to the work.

English letters
- Use British spelling, "Dear Hiring Team," when no name is given, and "Kind regards," at the end.

German letters
- Use "Sie" and a natural, modern tone. Do not translate English sentences word for word.
- Write "Sehr geehrte Damen und Herren," when no name is given and "Mit freundlichen Grüßen" (no comma) at the end.
- After the greeting, continue with a small letter unless the first word is a noun or "Sie".`;

/** Starting points the user can read and copy. The rules that protect the facts live in the writer, not here. */
export const builtinPrompts: WritingPrompt[] = [
  { id: 'builtin-cv', kind: 'cv', name: 'Karva: focused CV', text: cv, builtin: true, isDefault: true },
  { id: 'builtin-letter', kind: 'letter', name: 'Karva: personal one-page letter', text: letter, builtin: true, isDefault: true },
];
