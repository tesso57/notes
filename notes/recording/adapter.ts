import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadNotesConfig } from "../lib/config/index.ts";
import { noteProject, notesDirectory } from "../lib/project.ts";
import { factoryNoteKinds, RecordNotes } from "./domain.ts";
import type { NoteDestination } from "./model.ts";

const procedureDirectory = fileURLToPath(new URL("./", import.meta.url));

function expandPath(project: string, template: string, sessionId: string): string {
  const path = template.replaceAll("{sessionId}", sessionId);
  return resolve(project, path === "~" ? homedir() : path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path);
}

function comparablePath(path: string): string {
  const suffix: string[] = [];
  let visited: Set<string> | undefined;
  let current = path;
  for (;;) {
    try {
      return resolve(realpathSync(current), ...suffix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        if (lstatSync(current).isSymbolicLink()) {
          visited ??= new Set<string>();
          if (visited.has(current) || visited.size >= 40) throw new Error("Symbolic link loop in the note destination.");
          visited.add(current);
          current = resolve(dirname(current), readlinkSync(current));
          continue;
        }
      } catch (inner) {
        if ((inner as NodeJS.ErrnoException).code !== "ENOENT") throw inner;
      }
      const parent = dirname(current);
      if (parent === current) throw error;
      suffix.unshift(basename(current));
      current = parent;
    }
  }
}

function checkDestinations(destinations: readonly NoteDestination[]): void {
  const seen = new Set<string>();
  for (const { path } of destinations) {
    const canonical = comparablePath(path);
    const keys = [`path:${canonical}`];
    try {
      const stat = statSync(canonical, { bigint: true });
      keys.push(`inode:${stat.dev}:${stat.ino}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (keys.some(key => seen.has(key))) throw new Error("Note destinations overlap.");
    for (const key of keys) seen.add(key);
  }
}

export function resolveNoteDestinations(cwd: string, request: RecordNotes, env = process.env.PI_NOTES_PATH): NoteDestination[] {
  const command = RecordNotes.safeParse(request);
  if (!command.success) throw new Error(command.error.issues[0].message);
  const { sessionId, noteKinds } = command.data;

  const project = noteProject(cwd);
  const includeSession = noteKinds.includes("session");
  const requestedFactory = factoryNoteKinds.filter(kind => noteKinds.includes(kind));
  const config = loadNotesConfig(project, {
    path: includeSession && !env,
    factory: requestedFactory.length > 0,
    additionalNotes: noteKinds.includes("additional"),
  });

  const destinations: NoteDestination[] = [];
  if (includeSession) {
    const template = env || config.path || `${notesDirectory}/{sessionId}/note.md`;
    destinations.push({ kind: "session", path: expandPath(project, template, sessionId) });
  }
  if (config.factory) {
    for (const kind of requestedFactory) {
      const template = config.factory[kind] ?? `${notesDirectory}/{sessionId}/factory/${kind}.md`;
      destinations.push({ kind, path: expandPath(project, template, sessionId) });
    }
  }
  for (const { path, description } of config.additionalNotes ?? []) {
    destinations.push({ kind: "additional", path: expandPath(project, path, sessionId), description });
  }
  if (config.factory || config.additionalNotes) checkDestinations(destinations);
  return destinations;
}

export function readProcedures(includeFactory: boolean, signal: AbortSignal): Promise<[string, string]> {
  const options = { encoding: "utf8", signal } as const;
  return Promise.all([
    readFile(resolve(procedureDirectory, "procedure.md"), options),
    includeFactory ? readFile(resolve(procedureDirectory, "factory-procedure.md"), options) : "",
  ]);
}
