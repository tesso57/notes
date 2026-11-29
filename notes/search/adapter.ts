import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chunkSize, emptyCache, type Cache, type Chunk } from "./model.ts";

const model = "text-embedding-3-large";

function splitNote(path: string, text: string): Chunk[] {
  const chunks: Chunk[] = [];
  let part = "";
  let length = 0;
  let startLine = 1;
  let line = 1;
  let fence = "";
  function flush() {
    if (part.trim()) chunks.push({ path, line: startLine, text: part, hash: createHash("sha256").update(part).digest("hex") });
    part = "";
    length = 0;
  }
  for (const [row] of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(row);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
    } else if (marker) {
      fence = marker[1];
    } else if (/^ {0,3}#{1,6}(?:\s|$)/.test(row)) {
      flush();
    }
    const chars = Array.from(row);
    if (length + chars.length > chunkSize) flush();
    for (let offset = 0; offset < chars.length; offset += chunkSize) {
      if (!length) startLine = line;
      const slice = chars.slice(offset, offset + chunkSize);
      part += slice.join("");
      length += slice.length;
      if (length === chunkSize) flush();
    }
    line++;
  }
  flush();
  return chunks;
}

export async function readNoteChunks(root: string): Promise<Chunk[]> {
  for (const dir of [dirname(root), root]) {
    const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (info?.isSymbolicLink()) throw new Error(`Search directories cannot be symbolic links: ${dir}`);
  }
  const chunks: Chunk[] = [];
  async function visit(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && dir === root) return [];
      throw error;
    });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        const text = await readFile(path, "utf8");
        for (const chunk of splitNote(path, text)) chunks.push(chunk);
      }
    }
  }
  await visit(root);
  return chunks;
}

export async function embed(input: string[], key: string | undefined, signal?: AbortSignal): Promise<number[][]> {
  if (!key) throw new Error("GUARD_OPENAI_API_KEY is not set.");
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input, encoding_format: "float" }),
  });
  if (!response.ok) throw new Error(`The OpenAI Embeddings API returned HTTP ${response.status}. Check the key permissions, quota, and network settings.`);
  const body = await response.json() as { data?: { index: number; embedding: unknown }[] };
  if (!Array.isArray(body.data) || body.data.length !== input.length) throw new Error("Invalid response from the embeddings API.");
  const vectors: number[][] = Array(input.length);
  for (const item of body.data) {
    if (!Number.isInteger(item.index) || item.index < 0 || item.index >= input.length || vectors[item.index] ||
        !Array.isArray(item.embedding) || item.embedding.length !== 3072 ||
        !item.embedding.every((n: unknown) => typeof n === "number" && Number.isFinite(n))) throw new Error("Invalid vector in the embeddings API response.");
    vectors[item.index] = item.embedding as number[];
  }
  return vectors;
}

function validVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 3072 && value.every(n => typeof n === "number" && Number.isFinite(n));
}

export async function readCache(path: string): Promise<Cache> {
  try {
    const data = JSON.parse(await readFile(path, "utf8"));
    if (!data || typeof data !== "object" || data.version !== 2 || data.model !== model) return emptyCache();
    const parse = (entries: unknown): Map<string, number[]> => new Map(Array.isArray(entries) ? entries.filter((entry: unknown) => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === "string" && /^[0-9a-f]{64}$/.test(entry[0]) && validVector(entry[1])) : []);
    const queries = parse(data.queries);
    while (queries.size > 1000) queries.delete(queries.keys().next().value!);
    return { notes: parse(data.notes), queries };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return emptyCache();
    throw error;
  }
}

export async function writeCache(path: string, cache: Cache): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 2, model, notes: [...cache.notes], queries: [...cache.queries] }), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

export async function cacheRevision(path: string): Promise<string | undefined> {
  try {
    const { dev, ino, size, ctimeNs } = await stat(path, { bigint: true });
    return `${dev}/${ino}/${size}/${ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
