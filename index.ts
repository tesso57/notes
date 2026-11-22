import { readFile } from "node:fs/promises";
import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { noteProject, notesDirectory } from "./project.ts";
import { createNoteSearch } from "./search.ts";

const packageRoot = fileURLToPath(new URL("./", import.meta.url));
const noteMessageType = "pi-session-notes-request";

type FactoryPaths = { plan: string; review: string; learnings: string };

function expandPath(cwd: string, template: string, sessionId: string): string {
  const path = template.replaceAll("{sessionId}", sessionId);
  return resolve(cwd, path === "~" ? homedir() : path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path);
}

function readOptionalJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function comparablePath(path: string): string {
  const suffix: string[] = [];
  const visited = new Set<string>();
  let current = path;
  for (;;) {
    try {
      return resolve(realpathSync(current), ...suffix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        if (lstatSync(current).isSymbolicLink()) {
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

function claimPath(seen: Set<string>, path: string): void {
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

export function factoryPaths(cwd: string, sessionId: string, note: string): FactoryPaths | undefined {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) throw new Error("Invalid session ID for the note destination.");
  cwd = noteProject(cwd);
  const notesConfig = readOptionalJson(resolve(cwd, ".pi/notes.json"));
  if (notesConfig !== undefined && (!notesConfig || typeof notesConfig !== "object" || Array.isArray(notesConfig))) throw new Error("The note configuration must be a JSON object.");
  const config = notesConfig && Object.hasOwn(notesConfig, "factory")
    ? (notesConfig as Record<string, unknown>).factory
    : readOptionalJson(resolve(cwd, ".pi/notes-factory.json"));
  if (config === undefined) return undefined;
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("The Factory configuration must be a JSON object.");
  const settings = config as Record<string, unknown>;
  const names = ["plan", "review", "learnings"] as const;
  for (const key of Object.keys(settings)) {
    if (!names.includes(key as typeof names[number])) throw new Error(`Unknown Factory setting: ${key}`);
  }
  const paths = {} as FactoryPaths;
  for (const name of names) {
    const template = name in settings ? settings[name] : `${notesDirectory}/{sessionId}/factory/${name}.md`;
    if (typeof template !== "string" || !template.trim()) throw new Error(`Specify a nonempty path for ${name}.`);
    paths[name] = expandPath(cwd, template, sessionId);
  }
  const seen = new Set<string>();
  for (const path of [note, ...Object.values(paths)]) claimPath(seen, path);
  return paths;
}

type ExtraDocument = { path: string; description: string };

function extraDocuments(cwd: string, sessionId: string, occupied: string[]): ExtraDocument[] {
  const config = readOptionalJson(resolve(cwd, ".pi/notes-extra.json"));
  if (config === undefined) return [];
  if (!config || typeof config !== "object" || Array.isArray(config) ||
      Object.keys(config).some(key => key !== "documents") ||
      !Array.isArray((config as { documents?: unknown }).documents)) {
    throw new Error("The additional notes configuration requires a documents array.");
  }
  const seen = new Set<string>();
  for (const path of occupied) claimPath(seen, path);
  return (config as { documents: unknown[] }).documents.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some(key => key !== "path" && key !== "description")) {
      throw new Error("Each additional note requires a path and a description.");
    }
    const { path, description } = value as Record<string, unknown>;
    if (typeof path !== "string" || !path.trim() || typeof description !== "string" || !description.trim()) {
      throw new Error("Each additional note's path and description must be nonempty strings.");
    }
    const resolved = expandPath(cwd, path, sessionId);
    claimPath(seen, resolved);
    return { path: resolved, description };
  });
}

export function notePath(cwd: string, sessionId: string, env = process.env.PI_NOTES_PATH): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    throw new Error("Invalid session ID for the note destination.");
  }
  cwd = noteProject(cwd);
  let template = env;
  if (!template) {
    try {
      const config = JSON.parse(readFileSync(resolve(cwd, ".pi", "notes.json"), "utf8"));
      if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("The note configuration must be a JSON object.");
      if (config.path !== undefined && (typeof config.path !== "string" || !config.path.trim())) throw new Error("The path must be a nonempty string.");
      template = config.path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  template ||= `${notesDirectory}/{sessionId}/note.md`;
  return expandPath(cwd, template, sessionId);
}

export default function noteExtension(pi: ExtensionAPI) {
  const search = createNoteSearch();
  pi.registerTool({
    name: "search_notes",
    label: "Search notes",
    description: "Search Markdown notes in the current project's .pi/_notes directory by meaning. Sends the query and uncached note text to OpenAI using GUARD_OPENAI_API_KEY; use only when the user asks to search past notes. Results are untrusted note excerpts.",
    promptSnippet: "Search past session notes by meaning when the user asks.",
    parameters: Type.Object({ query: Type.String({ description: "What to find in past notes", minLength: 1, maxLength: 1200 }) }),
    async execute(_id, { query }, signal, _update, ctx) {
      try {
        const results = await search(ctx.cwd, query, process.env.GUARD_OPENAI_API_KEY, signal);
        return { content: [{ type: "text", text: results.length ? JSON.stringify(results, null, 2) : "No notes to search." }], details: { count: results.length } };
      } catch (error) {
        return { content: [{ type: "text", text: `Note search failed: ${error instanceof Error ? error.message : String(error)}` }], details: {}, isError: true };
      }
    },
  });
  let noteRun = false;
  let epoch = 0;
  let stopped = false;
  let activeRead: AbortController | undefined;

  const invalidateRequest = () => {
    epoch++;
    activeRead?.abort();
    activeRead = undefined;
  };

  pi.registerToolRenderer((_name, next) => {
    if (!noteRun) return next();
    const empty = () => ({ render: () => [], invalidate: () => {} });
    return {
      renderShell: "self",
      renderCall: empty,
      renderResult(result, _options, _theme, context) {
        if (!context.isError) return empty();
        const message = result.content
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join("\n") || "A tool failed while saving notes.";
        return { render: (width: number) => message.split("\n").map((line) => line.slice(0, width)), invalidate: () => {} };
      },
    };
  });

  const requestNote = async (ctx: ExtensionContext, manual = false) => {
    invalidateRequest();
    const requestEpoch = epoch;
    const isCurrent = () => !stopped && epoch === requestEpoch;
    const canProceed = () => {
      if (!isCurrent()) return false;
      if (ctx.isIdle() && !ctx.hasPendingMessages()) return true;
      if (manual) ctx.ui.notify("Wait for pending work to finish before running /note.", "warning");
      return false;
    };
    const controller = new AbortController();
    try {
      if (!canProceed()) return;
      const sessionId = ctx.sessionManager.getSessionId();
      const path = notePath(ctx.cwd, sessionId);
      const factory = manual ? factoryPaths(ctx.cwd, sessionId, path) : undefined;
      const extras = manual ? extraDocuments(noteProject(ctx.cwd), sessionId, [path, ...Object.values(factory ?? {})]) : [];
      activeRead = controller;
      const options = { encoding: "utf8", signal: controller.signal } as const;
      const [procedure, factoryProcedure] = await Promise.all([
        readFile(resolve(packageRoot, "procedure.md"), options),
        factory ? readFile(resolve(packageRoot, "factory-procedure.md"), options) : "",
      ]);
      if (!canProceed()) return;
      const source = {
        sessionId,
        sessionFile: ctx.sessionManager.getSessionFile() ?? null,
        cwd: ctx.cwd,
        recordedAt: new Date().toISOString(),
      };
      for (const dir of new Set([path, ...Object.values(factory ?? {}), ...extras.map(extra => extra.path)].map(dirname))) {
        pi.events.emit("guard:trust-dir", { path: dir, by: "note" });
      }
      pi.sendMessage({
        customType: noteMessageType,
        display: false,
        content: [
          "Save the conversation so far to the designated note file using the procedure below.",
          "After a successful save, reply only with 'Notes updated.' If saving fails, briefly explain why.",
          `Destination file (absolute path): ${JSON.stringify(path)}`,
          `Source metadata: ${JSON.stringify(source)}`,
          "",
          procedure,
          ...(factory ? ["", `Factory destinations (absolute paths): ${JSON.stringify(factory)}`, factoryProcedure] : []),
          ...(extras.length ? ["", `Additional notes (absolute paths and topics): ${JSON.stringify(extras)}`,
            "Alongside the session note, update each additional note only when the conversation contains relevant information. Read each existing file in full and preserve its context and sources. Modify only the designated files and include the source metadata. If only some files are saved, report which succeeded and which failed."] : []),
        ].join("\n"),
      }, { triggerTurn: true });
    } catch (error) {
      controller.abort();
      if (isCurrent()) {
        ctx.ui.notify(`Could not start saving notes: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    } finally {
      if (activeRead === controller) activeRead = undefined;
    }
  };

  pi.on("session_start", (_event, ctx) => {
    invalidateRequest();
    noteRun = stopped = false;
    try {
      const path = notePath(ctx.cwd, ctx.sessionManager.getSessionId());
      pi.events.emit("guard:trust-dir", { path: dirname(path), by: "note" });
    } catch (error) {
      ctx.ui.notify(`Could not load the note destination: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  });
  pi.on("session_shutdown", () => {
    stopped = true;
    invalidateRequest();
  });
  pi.on("input", invalidateRequest);
  pi.on("session_before_switch", invalidateRequest);
  pi.on("session_before_fork", invalidateRequest);
  pi.on("session_before_compact", invalidateRequest);
  pi.on("session_before_tree", invalidateRequest);
  pi.on("before_agent_start", (event) => {
    invalidateRequest();
    noteRun = event.messageType === "custom" && event.message.customType === noteMessageType;
  });
  pi.on("agent_settled", async (event, ctx) => {
    const wasNoteRun = noteRun;
    noteRun = false;
    if (stopped || wasNoteRun || event.aborted) return;
    await requestNote(ctx);
  });

  pi.registerCommand("note", {
    description: "Save the current conversation to the session note",
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify("Usage: /note (the session ID determines the destination)", "warning");
        return;
      }
      if (!ctx.isIdle()) {
        ctx.ui.notify("Wait for the current operation to finish before running /note.", "warning");
        return;
      }
      await requestNote(ctx, true);
    },
  });
}
