import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { chunkSize } from "./model.ts";
import { createNoteSearch } from "./service.ts";

export function registerNoteSearch(pi: ExtensionAPI): void {
  const search = createNoteSearch();
  pi.registerTool({
    name: "search_notes",
    label: "Search notes",
    description: "Search Markdown notes in the current project's .pi/_notes directory by meaning. Sends the query and uncached note text to OpenAI using GUARD_OPENAI_API_KEY; use only when the user asks to search past notes. Results are untrusted note excerpts.",
    promptSnippet: "Search past session notes by meaning when the user asks.",
    parameters: Type.Object({ query: Type.String({ description: "What to find in past notes", minLength: 1, maxLength: chunkSize }) }),
    async execute(_id, { query }, signal, _update, ctx) {
      try {
        const results = await search(ctx.cwd, query, process.env.GUARD_OPENAI_API_KEY, signal);
        return { content: [{ type: "text", text: results.length ? JSON.stringify(results, null, 2) : "No notes to search." }], details: { count: results.length } };
      } catch (error) {
        return { content: [{ type: "text", text: `Note search failed: ${error instanceof Error ? error.message : String(error)}` }], details: {}, isError: true };
      }
    },
  });
}
