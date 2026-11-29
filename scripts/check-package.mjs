import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
if (!Array.isArray(manifest.pi?.extensions) || !manifest.pi.extensions.length ||
    !manifest.pi.extensions.every(entry => typeof entry === "string" && entry.trim())) {
  throw new Error("package.json must declare at least one non-empty pi.extensions entry.");
}

const npmCli = process.env.npm_execpath;
const packArgs = ["pack", "--dry-run", "--json", "--ignore-scripts"];
const packed = JSON.parse(npmCli
  ? execFileSync(process.execPath, [npmCli, ...packArgs], { encoding: "utf8" })
  : execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", packArgs, { encoding: "utf8", shell: process.platform === "win32" }));
const files = new Set(packed[0].files.map(({ path }) => path));

function runtimeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith(".") || /\.(?:test|fixture)\.ts$/.test(entry.name)) return [];
    const path = posix.join(dir, entry.name);
    return entry.isDirectory() ? runtimeFiles(path) : [path];
  });
}

const required = new Set([
  "package.json",
  "README.md",
  ...manifest.pi.extensions.map((path) => path.replace(/^\.\//, "")),
  ...runtimeFiles("notes"),
]);
const missing = [...required].filter(path => !files.has(path));
if (missing.length) throw new Error(`Missing from npm package: ${missing.join(", ")}`);
const testFiles = [...files].filter(path => /\.(?:test|fixture)\.ts$/.test(path));
if (testFiles.length) throw new Error(`Test files in npm package: ${testFiles.join(", ")}`);
console.log(`Package includes ${required.size} required files.`);
