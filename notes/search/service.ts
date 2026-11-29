import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { noteProject, notesDirectory } from "../lib/project.ts";
import { cacheRevision, embed, readCache, readNoteChunks, writeCache } from "./adapter.ts";
import { chunkSize, emptyCache, type Cache, type Chunk, type NoteSearchResult } from "./model.ts";

function similarity(a: number[], b: number[]): number {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

function pruneAndCollectNoteTexts(chunks: Chunk[], noteVectors: Cache["notes"]): [string, string][] {
  const textsToEmbed = new Map<string, string>();
  for (const { hash, text } of chunks) textsToEmbed.set(hash, text);

  for (const hash of noteVectors.keys()) {
    if (!textsToEmbed.delete(hash)) noteVectors.delete(hash);
  }
  return [...textsToEmbed];
}

async function refreshNoteVectors(
  chunks: Chunk[],
  noteVectors: Cache["notes"],
  key: string | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  const cachedCount = noteVectors.size;
  const missing = pruneAndCollectNoteTexts(chunks, noteVectors);
  const changed = missing.length > 0 || noteVectors.size !== cachedCount;
  for (let i = 0; i < missing.length; i += 32) {
    const batch = missing.slice(i, i + 32);
    const vectors = await embed(batch.map(([, text]) => text), key, signal);
    batch.forEach(([hash], j) => noteVectors.set(hash, vectors[j]));
  }
  return changed;
}

export function createNoteSearch() {
  let previous: { path: string; revision: string; cache: Cache } | undefined;

  async function loadSearchCache(path: string): Promise<Cache> {
    const revision = await cacheRevision(path);
    if (revision === undefined) return emptyCache();
    if (previous?.path !== path || previous.revision !== revision) {
      previous = { path, revision, cache: await readCache(path) };
    }
    const { notes, queries } = previous.cache;
    return { notes: new Map(notes), queries: new Map(queries) };
  }

  return async (cwd: string, query: string, key: string | undefined, signal?: AbortSignal): Promise<NoteSearchResult[]> => {
    const q = query.trim();
    if (!q || Array.from(q).length > chunkSize) throw new Error("Enter a search query between 1 and 1200 characters.");
    signal?.throwIfAborted();
    const root = resolve(noteProject(cwd), notesDirectory);
    const chunks = await readNoteChunks(root);
    const cachePath = join(root, ".notes-search-cache.json");
    const cache = await loadSearchCache(cachePath);
    if (!chunks.length) {
      if (cache.notes.size) {
        cache.notes.clear();
        await writeCache(cachePath, cache);
      }
      return [];
    }

    const noteVectorsChanged = await refreshNoteVectors(chunks, cache.notes, key, signal);
    const queryHash = createHash("sha256").update(q).digest("hex");
    const shouldWriteCache = noteVectorsChanged || Array.from(cache.queries.keys()).at(-1) !== queryHash;
    const queryVector = cache.queries.get(queryHash) ?? (await embed([q], key, signal))[0];
    cache.queries.delete(queryHash);
    cache.queries.set(queryHash, queryVector);
    while (cache.queries.size > 1000) cache.queries.delete(cache.queries.keys().next().value!);
    if (shouldWriteCache) await writeCache(cachePath, cache);
    const results = chunks.map(chunk => ({ path: relative(cwd, chunk.path), line: chunk.line, text: chunk.text, score: similarity(queryVector, cache.notes.get(chunk.hash)!) }));
    return results.sort((a, b) => b.score - a.score).slice(0, 5);
  };
}
