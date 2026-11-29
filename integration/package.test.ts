import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";

test("Pi loads the installed notes package with its runtime dependency", async t => {
  const dir = await mkdtemp(join(tmpdir(), "notes-package-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = fileURLToPath(new URL("../", import.meta.url));
  const npmCli = process.env.npm_execpath;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith("npm_config_")));
  Object.assign(env, {
    npm_config_cache: join(dir, "cache"),
    npm_config_userconfig: join(dir, "user.npmrc"),
    npm_config_globalconfig: join(dir, "global.npmrc"),
  });
  const npm = (args: string[], cwd: string) => npmCli
    ? execFileSync(process.execPath, [npmCli, ...args], { cwd, env, encoding: "utf8" })
    : execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd, env, encoding: "utf8", shell: process.platform === "win32" });

  const archives = JSON.parse(npm([
    "pack", "--ignore-scripts", "--json", "--pack-destination", dir, ".", resolve(root, "node_modules/zod"),
  ], root)) as { name: string; filename: string }[];
  const notes = archives.find(archive => archive.name === "pi-session-notes");
  const zod = archives.find(archive => archive.name === "zod");
  assert.ok(notes && zod);

  const project = join(dir, "project");
  await mkdir(project);
  await writeFile(join(project, "package.json"), JSON.stringify({
    name: "notes-package-fixture",
    private: true,
    dependencies: { "pi-session-notes": pathToFileURL(join(dir, notes.filename)).href },
    overrides: { zod: pathToFileURL(join(dir, zod.filename)).href },
  }));
  npm(["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps"], project);
  await readFile(join(project, "node_modules/zod/package.json"), "utf8");

  const packageDir = join(project, "node_modules/pi-session-notes");
  const manifest = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8")) as { pi: { extensions: string[] } };
  const loader = new DefaultResourceLoader({
    cwd: project,
    agentDir: join(dir, "agent"),
    additionalExtensionPaths: manifest.pi.extensions.map(entry => resolve(packageDir, entry)),
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  const result = loader.getExtensions();
  assert.deepEqual(result.errors, []);
  assert.ok(result.extensions.some(extension => extension.commands.has("note") && extension.tools.has("search_notes")));
});
