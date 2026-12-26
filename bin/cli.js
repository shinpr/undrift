#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "smol-toml";

const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));
const prompt = "undrift.md";
const auditorName = "drift-auditor";
const auditor = `agents/${auditorName}.toml`;
const config = "config.toml";
const manifest = ".undrift.json";
const key = "model_instructions_file";
const setting = `${key} = "${prompt}"`;

const help = `Undrift ${version}
Usage: undrift <install|status|update|uninstall> [--user] [--dry-run]

Default: the current directory's .codex/
--user:  CODEX_HOME (default: ~/.codex)
--dry-run: preview changes without writing files

Install replaces the built-in Codex instructions in this scope and makes
${auditorName} available on request. Start a new session after changes.`;

function hash(text) {
  return createHash("sha256").update(text).digest("hex");
}

function checkDirectory(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`Expected a real directory: ${dir}`);
}

function read(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`Expected a regular file: ${file}`);
  const data = fs.readFileSync(file);
  if (!Buffer.from(data.toString()).equals(data)) throw new Error(`Invalid UTF-8: ${file}`);
  return data.toString();
}

// Replace whole files without truncating the originals, including during rollback.
function write(file, before, after, mode) {
  if (read(file) !== before) throw new Error(`File changed during operation: ${file}`);
  if (after === null) return fs.unlinkSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, after, { flag: "wx", mode });
    if (before === null) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function apply(changes, dryRun) {
  const done = [];
  try {
    for (const change of changes) {
      const { file, before, after, mode } = change;
      console.log(`${after === null ? "Remove" : before === null ? "Create" : "Update"} ${file}`);
      if (dryRun) continue;
      write(file, before, after, mode);
      done.push(change);
    }
  } catch (error) {
    for (const { file, before, after, mode } of done.reverse()) {
      try {
        write(file, after, before, mode);
      } catch (rollbackError) {
        console.error(`Could not restore ${file}: ${rollbackError.message}`);
      }
    }
    throw error;
  }
}

function parseToml(text) {
  try {
    return parse(text.replace(/^\uFEFF/, ""), { integersAsBigInt: true });
  } catch {
    // TOML diagnostics may include lines containing credentials.
    return null;
  }
}

function readConfig(text) {
  const settings = parseToml(text);
  if (!settings) throw new Error("Cannot parse config.toml. Check its TOML syntax.");
  return settings;
}

function checkAuditorName(root, settings) {
  if (Object.hasOwn(settings.agents ?? {}, auditorName)) {
    throw new Error(`Agent ${auditorName} is already defined in ${config}.`);
  }
  const dir = path.join(root, "agents");
  if (!fs.existsSync(dir)) return;
  // Codex discovers agents by their declared name, even in differently named files.
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".toml") || name === path.basename(auditor)) continue;
    const file = path.join(dir, name);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    if (parseToml(fs.readFileSync(file, "utf8"))?.name === auditorName) {
      throw new Error(`Agent ${auditorName} is already defined in agents/${name}.`);
    }
  }
}

function addSetting(text, settings) {
  for (const name of [key, "experimental_instructions_file"]) {
    if (Object.hasOwn(settings, name)) {
      throw new Error(`config.toml already defines ${name}. Refusing to replace it.`);
    }
  }
  // Keep the rest byte-for-byte, including a leading schema directive.
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return text.replace(/^\uFEFF?(?:#:schema[^\n]*\n)?/, start => start + setting + eol);
}

function pointsToPrompt(root, selected) {
  if (typeof selected !== "string") return false;
  const file = selected.startsWith("~/")
    ? path.resolve(os.homedir(), selected.slice(2))
    : path.resolve(root, selected);
  const installed = path.join(root, prompt);
  if (file === installed) return true;
  // Resolve symlinks and the filesystem's spelling of each path before removal.
  try {
    return fs.realpathSync.native(file) === fs.realpathSync.native(installed);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

function removeSetting(text, settings, createdConfig) {
  if (settings[key] !== prompt) return text;
  // Only remove our exact line. A lookalike inside a TOML string must never be removed.
  const lines = text.split(/(?<=\n)/);
  const index = lines.findIndex(line => line.trim() === setting);
  if (index >= 0) lines[index] = lines[index].startsWith("\uFEFF") ? "\uFEFF" : "";
  const result = lines.join("");
  if (Object.hasOwn(readConfig(result), key)) {
    throw new Error(`The Undrift setting was edited. Remove ${key} manually before uninstalling.`);
  }
  return createdConfig && !result ? null : result;
}

function readManifest(text) {
  if (text === null) return null;
  const state = JSON.parse(text);
  if (typeof state?.version !== "string" || typeof state.createdConfig !== "boolean" ||
      ![prompt, auditor].every(name => /^[a-f0-9]{64}$/.test(state.hashes?.[name]))) {
    throw new Error(`Invalid ${manifest}. Check it before continuing.`);
  }
  return state;
}

function checkUpdateVersion(installed) {
  // Compare stable releases numerically: 0.10.0 comes after 0.2.0.
  if (![installed, version].every(value => /^\d+\.\d+\.\d+$/.test(value))) {
    throw new Error("Cannot compare Undrift versions. Expected major.minor.patch.");
  }
  const current = installed.split(".").map(Number);
  const target = version.split(".").map(Number);
  for (let i = 0; i < current.length; i++) {
    if (current[i] < target[i]) return;
    if (current[i] > target[i]) {
      throw new Error(`Installed Undrift ${installed} is newer than ${version}. Use @shinpr/undrift@latest.`);
    }
  }
}

function main([command, ...flags]) {
  if (!command || ["-h", "--help"].includes(command)) return console.log(help);
  if (["-v", "--version"].includes(command)) return console.log(version);
  if (!["install", "update", "status", "uninstall"].includes(command) ||
      flags.some(flag => !["--user", "--dry-run"].includes(flag))) {
    throw new Error("Invalid arguments. See undrift --help.");
  }

  const user = flags.includes("--user");
  const dryRun = flags.includes("--dry-run");
  const root = user ? process.env.CODEX_HOME || path.join(os.homedir(), ".codex") : path.resolve(".codex");
  if (!path.isAbsolute(root)) throw new Error("CODEX_HOME must be an absolute path.");
  console.log(`${dryRun ? "[dry run] " : ""}${user ? "User" : "Project"}: ${root}`);
  checkDirectory(root);
  checkDirectory(path.join(root, "agents"));

  // Never use paths supplied by a project's manifest as write targets.
  const current = Object.fromEntries([manifest, config, prompt, auditor].map(name =>
    [name, read(path.join(root, name))]));
  const state = readManifest(current[manifest]);
  if (!state && command === "status") return console.log("Undrift is not installed.");
  if (!state && command !== "install") throw new Error("Undrift is not installed.");
  if (state && command === "install") throw new Error("Already installed. Use update.");
  if (command === "update") checkUpdateVersion(state.version);

  const text = current[config] ?? "";
  const settings = readConfig(text);
  if (command === "install" || command === "update") checkAuditorName(root, settings);
  const selected = settings[key];
  const enabled = pointsToPrompt(root, selected);
  const changes = [];
  function plan(name, after) {
    const before = current[name];
    if (before === after) return;
    const file = path.join(root, name);
    const mode = before === null ? 0o600 : fs.statSync(file).mode & 0o777;
    changes.push({ file, before, after, mode });
  }

  if (command === "status") {
    console.log(`Undrift ${state.version}; ${config}: ${enabled ? "configured" : "setting missing or changed"}`);
  } else if (command === "update" && !enabled) {
    throw new Error(`Restore '${setting}' in ${config} before updating.`);
  } else if (command === "uninstall" && current[config] !== null) {
    if (enabled && selected !== prompt) {
      throw new Error(`Remove the customized ${key} setting before uninstalling.`);
    }
    plan(config, removeSetting(text, settings, state.createdConfig));
  }

  const hashes = {};
  for (const name of [prompt, auditor]) {
    const content = current[name];
    if (!state && content !== null) throw new Error(`Refusing to overwrite existing ${name}.`);
    const modified = state && content !== null && hash(content) !== state.hashes[name];
    if (command === "status") {
      console.log(`${name}: ${content === null ? "missing" : modified ? "modified" : "unchanged"}`);
    } else if (modified) {
      console.log(`Keep locally modified ${name}`);
      hashes[name] = state.hashes[name];
    } else if (command === "uninstall") {
      plan(name, null);
    } else {
      const asset = new URL(`../assets/${path.basename(name)}`, import.meta.url);
      const source = fs.readFileSync(asset, "utf8");
      hashes[name] = hash(source);
      plan(name, source);
    }
  }
  if (command === "status") return;
  if (command === "install") plan(config, addSetting(text, settings));
  const next = { version, createdConfig: state?.createdConfig ?? (current[config] === null), hashes };
  plan(manifest, command === "uninstall" ? null : JSON.stringify(next, null, 2) + "\n");
  if (!changes.length) return console.log("No changes.");
  apply(changes, dryRun);
  if (!dryRun) console.log("Start a new Codex session to pick up the changes.");
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Undrift: ${error.message}`);
  process.exitCode = 1;
}
