import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { notesConfigPath } from "../project.ts";

const Settings = z.record(z.string(), z.unknown());
const nonemptyString = z.string().refine(value => value.trim().length > 0, "Expected a nonempty string.");

export const NotesConfig = z.object({
  path: nonemptyString.optional(),
  factory: z.strictObject({
    plan: nonemptyString.optional(),
    review: nonemptyString.optional(),
    learnings: nonemptyString.optional(),
  }).readonly().optional(),
  additionalNotes: z.array(z.strictObject({
    path: nonemptyString,
    description: nonemptyString,
  }).readonly()).readonly().optional(),
}).readonly();
export type NotesConfig = z.infer<typeof NotesConfig>;

export function loadNotesConfig(project: string, fields: Readonly<Record<keyof NotesConfig, boolean>>): NotesConfig {
  if (!fields.path && !fields.factory && !fields.additionalNotes) return {};

  try {
    const settings = Settings.safeParse(JSON.parse(readFileSync(resolve(project, notesConfigPath), "utf8")));
    if (!settings.success) throw new Error("The note configuration must be a JSON object.");

    const result = NotesConfig.safeParse({
      path: fields.path ? settings.data.path : undefined,
      factory: fields.factory ? settings.data.factory : undefined,
      additionalNotes: fields.additionalNotes ? settings.data.additionalNotes : undefined,
    });
    if (result.success) return result.data;
    const issue = result.error.issues[0];
    throw new Error(`Invalid note setting ${issue.path.join(".")}: ${issue.message}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}
