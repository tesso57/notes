import { z } from "zod";

export const chunkSize = 1200;

export const NoteSearchResult = z.object({
  path: z.string(),
  line: z.int().positive(),
  text: z.string(),
  score: z.number(),
}).readonly();
export type NoteSearchResult = z.infer<typeof NoteSearchResult>;

export type Chunk = { path: string; line: number; text: string; hash: string };

export type Cache = { notes: Map<string, number[]>; queries: Map<string, number[]> };

export const emptyCache = (): Cache => ({ notes: new Map(), queries: new Map() });
