import { z } from "zod";
import { NoteKind } from "./domain.ts";

export const NoteDestination = z.object({
  kind: NoteKind,
  path: z.string(),
  description: z.string().optional(),
}).readonly();
export type NoteDestination = z.infer<typeof NoteDestination>;
