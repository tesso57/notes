import { readProcedures, resolveNoteDestinations } from "./adapter.ts";
import { factoryNoteKinds, type RecordNotes } from "./domain.ts";
import type { NoteDestination } from "./model.ts";

type PreparedRecording = {
  readonly destinations: readonly NoteDestination[];
  readonly procedure: string;
  readonly factoryProcedure: string;
};

function isFactoryNote({ kind }: NoteDestination): boolean {
  return factoryNoteKinds.some(name => name === kind);
}

export function createRecordingService() {
  let activeRead: AbortController | undefined;

  function cancel() {
    const controller = activeRead;
    activeRead = undefined;
    controller?.abort();
  }

  async function prepare(request: RecordNotes, cwd: string): Promise<PreparedRecording> {
    const destinations = resolveNoteDestinations(cwd, request);
    const controller = new AbortController();
    activeRead = controller;
    try {
      const [procedure, factoryProcedure] = await readProcedures(destinations.some(isFactoryNote), controller.signal);
      return { destinations, procedure, factoryProcedure };
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      if (activeRead === controller) activeRead = undefined;
    }
  }

  return { cancel, prepare };
}

export function formatRecording(prepared: PreparedRecording, sessionId: string, sessionFile: string | null, cwd: string): string {
  const { destinations, procedure, factoryProcedure } = prepared;
  const sessionPath = destinations.find(({ kind }) => kind === "session")?.path;
  const factoryPaths = Object.fromEntries(destinations.filter(isFactoryNote).map(({ kind, path }) => [kind, path]));
  const additional = destinations
    .filter(({ kind }) => kind === "additional")
    .map(({ path, description }) => ({ path, description }));

  return [
    "Save the conversation so far to the designated note file using the procedure below.",
    "After a successful save, reply only with 'Notes updated.' If saving fails, briefly explain why.",
    ...(sessionPath !== undefined ? [`Destination file (absolute path): ${JSON.stringify(sessionPath)}`] : []),
    `Source metadata: ${JSON.stringify({ sessionId, sessionFile, cwd, recordedAt: new Date().toISOString() })}`,
    "",
    procedure,
    ...(Object.keys(factoryPaths).length ? ["", `Factory destinations (absolute paths): ${JSON.stringify(factoryPaths)}`, factoryProcedure] : []),
    ...(additional.length ? ["", `Additional notes (absolute paths and topics): ${JSON.stringify(additional)}`,
      "Alongside the session note, update each additional note only when the conversation contains relevant information. Read each existing file in full and preserve its context and sources. Modify only the designated files and include the source metadata. If only some files are saved, report which succeeded and which failed."] : []),
  ].join("\n");
}
