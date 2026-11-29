import { z } from "zod";

export const NoteKind = z.enum(["session", "plan", "review", "learnings", "additional"]);
export type NoteKind = z.infer<typeof NoteKind>;

export const RecordNotes = z.object({
  sessionId: z.string().regex(/^[a-zA-Z0-9_-]+$/, "Invalid session ID for the note destination."),
  noteKinds: z.array(NoteKind).readonly(),
}).readonly();
export type RecordNotes = z.infer<typeof RecordNotes>;

export const factoryNoteKinds = ["plan", "review", "learnings"] as const satisfies readonly NoteKind[];
