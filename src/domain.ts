import { z } from 'zod';

export const factCategory = z.enum(['identity', 'education', 'experience', 'skill', 'language']);
// Answers to review questions are stored as facts too, but only the user can create them.
export const storedFactCategory = z.enum([...factCategory.options, 'answer']);
export const factFieldSchema = z.object({ label: z.string().min(1).max(40), value: z.string().min(1).max(300) });
export const extractionSchema = z.object({
  facts: z.array(z.object({
    label: z.string().min(1).max(100), category: factCategory,
    value: z.string().min(1).max(600), evidence: z.string().min(1).max(1200),
    fields: z.array(factFieldSchema).max(6),
  })).min(1).max(32),
  tracks: z.array(z.object({
    title: z.string().min(1).max(100), titleDe: z.string().min(1).max(100), keywords: z.array(z.string().min(1).max(100)).min(1).max(8),
    reason: z.string().min(1).max(600), evidenceLabels: z.array(z.string().min(1).max(100)).min(1).max(6),
  })).min(1).max(5),
  questions: z.array(z.string().min(1).max(400)).max(5),
});
export type Extraction = z.infer<typeof extractionSchema>;
export const factSchema = z.object({
  id: z.string().uuid(), label: z.string().min(1).max(400), category: storedFactCategory,
  value: z.string().min(1).max(600), originalValue: z.string().min(1).max(600),
  evidence: z.string().min(1).max(1200), evidenceValid: z.boolean(),
  origin: z.enum(['cv', 'confirmation', 'user']), status: z.enum(['pending', 'accepted', 'excluded']),
  // Structured parts of the value for display; absent on drafts made before fields existed or after a user edit.
  fields: z.array(factFieldSchema).max(6).optional(),
});
export const trackSchema = z.object({
  id: z.string().uuid(), title: z.string().min(1).max(100), titleDe: z.string().max(100).optional(), keywords: z.array(z.string().min(1).max(100)).min(1).max(8),
  reason: z.string().min(1).max(600), evidenceFactIds: z.array(z.string().uuid()).max(6),
  enabled: z.boolean(), approved: z.boolean().optional(), locations: z.array(z.string().min(1).max(100)).min(1).max(8),
  languages: z.array(z.enum(['English', 'German'])).min(1).max(2),
  employmentTypes: z.array(z.enum(['Job', 'Internship', 'Working student', 'PhD'])).min(1).max(4),
});
export const profileSchema = z.object({
  id: z.string().uuid(), documentId: z.string().uuid(), revision: z.number().int().nonnegative(),
  facts: z.array(factSchema).max(40), tracks: z.array(trackSchema).max(10),
  questions: z.array(z.string().max(400)).max(8), createdAt: z.string(),
});
export type Fact = z.infer<typeof factSchema>;
export type SearchTrack = z.infer<typeof trackSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type CvDocument = { id: string; filename: string; sha256: string; characters: number; text: string; createdAt: string };
export type AnalysisRun = {
  id: string; documentId: string; status: 'running' | 'completed' | 'failed' | 'cancelled';
  stage: 'reading' | 'analyzing' | 'checking' | 'ready'; model: string; createdAt: string;
  events: { at: string; message: string }[]; error?: string;
};
export type Connection = { connected: boolean; signIns: number; email?: string; model?: string; expiresAt?: number; analysesThisWeek?: number };
export type Workspace = {
  document?: CvDocument; draft?: Profile; accepted?: Profile; run?: AnalysisRun;
  connection: Connection; suppliedCvAvailable: boolean; evidencePages?: Record<string, number>;
};
export type UpdateStatus = {
  state: 'checking' | 'current' | 'available' | 'blocked' | 'unreachable' | 'failed' | 'installing' | 'restarting';
  current?: { commit: string; date: string }; latest?: { commit: string; date: string };
  changes: string[]; step?: 'backup' | 'download' | 'packages' | 'build' | 'trial'; checkedAt?: string; message?: string; detail?: string; reachable?: boolean;
};
export class AppError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
