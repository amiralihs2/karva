import { z } from 'zod';

// Shared by the server and the interface: no Node imports here.

/** Career-page systems with a public, documented, key-free job feed. */
export const boardProviders = ['greenhouse', 'lever', 'ashby', 'personio', 'smartrecruiters', 'recruitee'] as const;
export type BoardProvider = typeof boardProviders[number];
export const slugPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
export type Company = {
  id: string; name: string;
  /** 'feed' is one of the fixed career sites in feeds/registry.ts; its slug is the feed id. */
  provider: BoardProvider | 'feed'; slug: string; origin: 'starter' | 'scout' | 'user'; group?: 'company' | 'research' | 'health' | 'platform';
  enabled: boolean; checkedAt?: string; openJobs?: number; error?: string;
  /** The site refused a request; Karva leaves it alone until then. */
  pausedUntil?: string;
  /** Which search tracks the last reading was for; after a change a feed is read again sooner. */
  checkedFor?: string;
  /** The last reading failed for a reason that passes, like no answer, so the site is asked again sooner. */
  retry?: boolean;
  /** The last reading was not the whole list, so a job missing in it may still be open. */
  partial?: boolean;
};

/** One posting exactly as a source returned it, reduced to plain text. */
export type Posting = {
  source: string; sourceId: string; url: string; title: string; company: string; location: string; remote: boolean;
  description: string; postedAt?: string; companyId?: string;
  /** The deadline as an ISO time, when the source names one; after it the job counts as closed. */
  closesAt?: string;
};
export type SourceReport = { source: string; status: 'ok' | 'failed'; fetched: number; kept: number; error?: string };

export const stages = ['new', 'saved', 'preparing', 'applied', 'interview', 'offer', 'rejected', 'withdrawn', 'dismissed'] as const;
export type Stage = typeof stages[number];
/** The stages shown under My applications, in order. */
export const applicationStages = ['saved', 'preparing', 'applied', 'interview', 'offer', 'rejected', 'withdrawn'] as const;

/** What the matcher model returns for one posting. */
export const matchOutputSchema = z.object({
  jobId: z.string().max(60),
  summary: z.string().max(400),
  requirements: z.array(z.object({
    requirement: z.string().max(200),
    quote: z.string().max(400),
    importance: z.enum(['must', 'nice']),
    status: z.enum(['met', 'partly', 'gap', 'unknown']),
    factIds: z.array(z.string().max(60)).max(5),
    note: z.string().max(300),
  })).max(14),
  blockers: z.array(z.object({ reason: z.string().max(200), quote: z.string().max(400) })).max(4),
  postingLanguage: z.enum(['English', 'German', 'Other']),
  /** Skills, tools and terms copied word for word from the posting, for the CV check. */
  keywords: z.array(z.object({ word: z.string().max(60), importance: z.enum(['must', 'nice']) })).max(16),
});
export type MatchOutput = z.infer<typeof matchOutputSchema>;
export type Requirement = MatchOutput['requirements'][number];
export type Match = {
  /** Computed by code from the checked requirements, never by the model. */
  score: number; verdict: 'apply' | 'maybe' | 'skip';
  summary: string; requirements: Requirement[]; blockers: MatchOutput['blockers']; postingLanguage: MatchOutput['postingLanguage'];
  profileKey: string; model: string; at: string;
  /** Requirements dropped because their quote is not in the posting; many of them make the result uncertain. */
  dropped?: number;
  /** Only words that really stand in the posting; missing in checks made before Karva collected them. */
  keywords?: MatchOutput['keywords'];
};

export type JobEvent = { at: string; message: string };
export type Job = {
  id: string; key: string; source: string; sourceId: string; url: string; title: string; company: string; location: string; remote: boolean;
  description: string; postedAt?: string; foundAt: string; lastSeenAt: string; companyId?: string; closesAt?: string;
  alsoOn: { source: string; url: string }[]; trackIds: string[];
  /** 0–100 from the keyword filter; decides which postings the matcher reads first. */
  relevance: number;
  match?: Match; matchError?: string;
  /** The user pasted the text, so a source may not replace it. */
  ownText?: boolean;
  stage: Stage; notes: string; nextAction: string; nextActionAt?: string; appliedAt?: string; history: JobEvent[];
};
export type JobSummary = Omit<Job, 'description' | 'match' | 'history'> & {
  /** recheck: the check is old and the next search makes a new one, as far as the daily limit allows. */
  match?: Pick<Match, 'score' | 'verdict' | 'summary'> & { stale: boolean; recheck?: boolean; gaps: number }; draft?: { id: string; approved: boolean; issues: number };
};

/** The parts of Karva that ask ChatGPT. Each has its own model and thinking level. */
export const aiParts = ['cv', 'match', 'scout', 'write', 'check'] as const;
export type AiPart = typeof aiParts[number];
export const thinkingLevels = ['auto', 'low', 'medium', 'high'] as const;
export type Thinking = typeof thinkingLevels[number];
/** An empty model means the main model. */
const aiChoiceSchema = z.object({ model: z.string().max(120), thinking: z.enum(thinkingLevels) });
export type AiChoice = z.infer<typeof aiChoiceSchema>;
/** What the user chose. A part without an entry follows the recommendation. */
export const aiChoicesSchema = z.partialRecord(z.enum(aiParts), aiChoiceSchema);
export type AiChoices = z.infer<typeof aiChoicesSchema>;
export type CatalogModel = { slug: string; name: string };
/** problem: why the list of models could not be read just now. */
export type AiModelsView = { choices: AiChoices; catalog: CatalogModel[]; problem?: string };

export const languages = ['English', 'German'] as const;
export type Language = typeof languages[number];
export const promptKinds = ['cv', 'letter'] as const;
export type PromptKind = typeof promptKinds[number];
export type WritingPrompt = { id: string; kind: PromptKind; name: string; text: string; builtin: boolean; isDefault: boolean };
export const promptInputSchema = z.object({ kind: z.enum(promptKinds), name: z.string().trim().min(1).max(60), text: z.string().trim().min(20).max(6000) });

/** What the writer model returns. CV edits address the paragraphs of the user's own DOCX by index. */
export const writerOutputSchema = z.object({
  cvEdits: z.array(z.object({
    paragraph: z.number().int().min(0).max(2000), action: z.enum(['rewrite', 'remove']),
    text: z.string().max(900), factIds: z.array(z.string().max(60)).max(6), reason: z.string().max(200),
  })).max(24),
  letter: z.object({
    subject: z.string().min(1).max(160), greeting: z.string().min(1).max(120),
    paragraphs: z.array(z.object({ text: z.string().min(1).max(1400), factIds: z.array(z.string().max(60)).max(8), postingQuote: z.string().max(400) })).min(2).max(7),
    closing: z.string().min(1).max(120),
  }),
  missing: z.array(z.string().max(250)).max(5),
});
export type WriterOutput = z.infer<typeof writerOutputSchema>;
/** What the independent checker model returns. */
export const checkerOutputSchema = z.object({
  issues: z.array(z.object({ where: z.string().max(40), quote: z.string().max(300), problem: z.string().max(300) })).max(20),
});
/** where: "cv:<paragraph>", "letter:<paragraph index>", "letter:subject", "letter:greeting" or "letter:closing". */
export type DraftIssue = { where: string; quote: string; problem: string; by: 'code' | 'checker' };
export type CvEdit = WriterOutput['cvEdits'][number] & { original: string };
export type Draft = {
  id: string; jobId: string; revision: number; createdAt: string; updatedAt: string; language: Language; model: string; documentId: string; profileKey: string;
  /** Copies, so a later prompt edit never changes what a draft says about itself. */
  prompts: Record<PromptKind, { id: string; name: string }>;
  cvEdits: CvEdit[]; letter: WriterOutput['letter']; missing: string[]; issues: DraftIssue[];
  /** The checker did not finish, so only the code checks ran. */
  uncheckedByAi?: boolean;
  /** Why the checker did not finish, when the user can do something about it. */
  uncheckedReason?: string;
  /** The model that checked this text; `model` is the one that wrote it. */
  checkerModel?: string; approvedAt?: string; submittedAt?: string;
  /** Name and contact lines copied at approval, so an approved letter never changes. */
  sender?: { name: string; contact: string[] };
};
export const draftPatchSchema = z.object({
  revision: z.number().int().nonnegative(),
  cvEdits: z.array(z.object({ paragraph: z.number().int().nonnegative(), action: z.enum(['rewrite', 'remove', 'keep']), text: z.string().trim().max(900) })).max(24),
  letter: z.object({ subject: z.string().trim().min(1).max(160), greeting: z.string().trim().min(1).max(120), paragraphs: z.array(z.string().trim().min(1).max(1400)).min(1).max(8), closing: z.string().trim().min(1).max(120) }),
});

export const scoutOutputSchema = z.object({
  companies: z.array(z.object({ name: z.string().max(100), careersUrl: z.string().max(400), reason: z.string().max(250) })).max(12),
  posts: z.array(z.object({ title: z.string().max(160), company: z.string().max(100), url: z.string().max(400), location: z.string().max(100), reason: z.string().max(250), postedAt: z.string().max(40) })).max(12),
});
export type Lead = {
  id: string; kind: 'company' | 'post'; title: string; company: string; url: string; location: string; reason: string; foundAt: string;
  status: 'new' | 'followed' | 'dismissed'; board?: { provider: BoardProvider; slug: string; openJobs: number };
  /** The address appeared in the web-search sources, so the model did not make it up. */
  seenInSearch: boolean;
};

export const settingsSchema = z.object({
  /** Hourly search while Karva is open. */
  automatic: z.boolean(),
  /** How many postings the matcher may read per day, and how many top matches get documents per day. */
  matchesPerDay: z.number().int().min(0).max(100), draftsPerDay: z.number().int().min(0).max(10),
  scoutDaily: z.boolean(), maxAgeDays: z.number().int().min(1).max(60),
  sources: z.object({ arbeitnow: z.boolean(), himalayas: z.boolean(), adzuna: z.boolean(), jooble: z.boolean().default(true), companies: z.boolean() }),
});
export type JobSettings = z.infer<typeof settingsSchema>;
export const defaultSettings: JobSettings = { automatic: false, matchesPerDay: 30, draftsPerDay: 3, scoutDaily: true, maxAgeDays: 21, sources: { arbeitnow: true, himalayas: true, adzuna: true, jooble: true, companies: true } };

export type PipelineStep = 'collect' | 'filter' | 'scout' | 'match' | 'write';
export type SearchRun = {
  id: string; status: 'running' | 'completed' | 'failed' | 'cancelled'; trigger: 'user' | 'schedule'; step: PipelineStep;
  startedAt: string; finishedAt?: string; sources: SourceReport[]; found: number; added: number; matched: number; drafted: number; leads: number;
  /** Plain sentences for the user: what was skipped or could not run, and why. */
  notes: string[]; error?: string;
  /** Why ChatGPT stopped before all work was done; shown openly, not only in the notes, until ChatGPT answers again or the user reconnects it. */
  aiStopped?: string;
};
/** What the user may enter in Settings; an empty text removes the key. Keys never come back from the server. */
export type SourceKeysInput = { adzunaAppId?: string; adzunaAppKey?: string; joobleKey?: string };
export type SourceKeysReady = { adzunaReady: boolean; joobleReady: boolean };
export type JobsSnapshot = {
  jobs: JobSummary[]; run?: SearchRun; settings: JobSettings; companies: Company[]; leads: Lead[]; prompts: WritingPrompt[];
  /** Work in progress for single jobs, by job id. */
  working: Record<string, 'matching' | 'writing'>;
  /** Microsoft Word is installed, so Karva can make PDF files with it. */
  pdfReady?: boolean;
  usedToday: { matches: number; drafts: number }; adzunaReady: boolean; joobleReady?: boolean;
  /** Why searching is impossible right now, in words for the user. */
  blocked?: string; nextSearchAt?: string;
};
/** Where a keyword of the posting stands. No total score: hiring programs differ, and an invented percentage would mislead. */
export type KeywordCheck = {
  word: string; importance: 'must' | 'nice';
  /** In the imported CV, and in the CV with this draft's changes (undefined without a draft). */
  before: boolean; after?: boolean;
  /** The word itself is not in the CV (with the changes, when there is a draft), but its translation is. */
  translated?: boolean;
  /** Accepted facts that mention it; only words are compared, so the user has to check them. Without one the user must not add it only to please a program. */
  factIds: string[];
};
/** One thing about the file that can stop a hiring program from reading it. */
export type LayoutCheck = { id: string; ok: boolean; title: string; detail: string };
export type CvCheck = {
  keywords: KeywordCheck[]; layout: LayoutCheck[];
  /** 'match': found by ChatGPT and verified in the posting. 'words': only known skill words found by code, because the job was not checked yet or long ago. */
  from: 'match' | 'words';
  /** From the finished PDF, when it was made for this draft revision. */
  pdf?: { cvPages: number; letterPages: number };
};
export type JobDetail = {
  check?: CvCheck;
  job: Job; stale: boolean; draft?: Draft;
  /** The accepted profile changed since this draft was written; its issues are rechecked against the current facts. */
  draftStale?: boolean; draftVersions: { id: string; createdAt: string; approved: boolean; submitted: boolean; prompts: string }[];
  /** Accepted facts by id, so requirements can show their proof. */
  facts: Record<string, { label: string; value: string }>;
};
