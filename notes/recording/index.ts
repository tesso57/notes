import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveNoteDestinations } from "./adapter.ts";
import { factoryNoteKinds, type NoteKind } from "./domain.ts";
import { createRecordingService, formatRecording } from "./service.ts";

const noteMessageType = "pi-session-notes-request";
const sessionNoteKinds = ["session"] as const;

export function registerNoteRecording(pi: ExtensionAPI): void {
  const recording = createRecordingService();
  let noteRun = false;
  let epoch = 0;
  let stopped = false;

  function invalidateRequest() {
    epoch++;
    recording.cancel();
  }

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

  async function requestNote(ctx: ExtensionContext, noteKinds: readonly NoteKind[], onBusy?: () => void) {
    invalidateRequest();
    const requestEpoch = epoch;
    const isCurrent = () => !stopped && epoch === requestEpoch;
    const canProceed = () => {
      if (!isCurrent()) return false;
      if (ctx.isIdle() && !ctx.hasPendingMessages()) return true;
      onBusy?.();
      return false;
    };

    try {
      if (!canProceed()) return;
      const sessionId = ctx.sessionManager.getSessionId();
      const prepared = await recording.prepare({ sessionId, noteKinds }, ctx.cwd);
      if (!canProceed()) return;
      const content = formatRecording(prepared, sessionId, ctx.sessionManager.getSessionFile() ?? null, ctx.cwd);
      for (const dir of new Set(prepared.destinations.map(({ path }) => dirname(path)))) {
        pi.events.emit("guard:trust-dir", { path: dir, by: "note" });
      }
      pi.sendMessage({ customType: noteMessageType, display: false, content }, { triggerTurn: true });
    } catch (error) {
      if (isCurrent()) {
        ctx.ui.notify(`Could not start saving notes: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    }
  }

  pi.on("session_start", (_event, ctx) => {
    invalidateRequest();
    noteRun = false;
    stopped = false;
    try {
      const [destination] = resolveNoteDestinations(ctx.cwd, {
        sessionId: ctx.sessionManager.getSessionId(),
        noteKinds: sessionNoteKinds,
      });
      pi.events.emit("guard:trust-dir", { path: dirname(destination.path), by: "note" });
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
    await requestNote(ctx, sessionNoteKinds);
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
      await requestNote(ctx, ["session", ...factoryNoteKinds, "additional"], () => {
        ctx.ui.notify("Wait for pending work to finish before running /note.", "warning");
      });
    },
  });
}
