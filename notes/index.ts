import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNoteRecording } from "./recording/index.ts";
import { registerNoteSearch } from "./search/index.ts";

export default function noteExtension(pi: ExtensionAPI): void {
  registerNoteSearch(pi);
  registerNoteRecording(pi);
}
