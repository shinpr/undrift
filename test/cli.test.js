import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "smol-toml";

const cli = path.resolve(import.meta.dirname, "../bin/cli.js");
const prompt = "undrift.md";
const auditor = "agents/drift-auditor.toml";
const setting = 'model_instructions_file = "undrift.md"';
const read = file => fs.readFileSync(file, "utf8");

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "undrift-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const home = path.join(cwd, "user home");
  const project = path.join(cwd, ".codex");
  function run(args, success = true, { entry = cli, env } = {}) {
    const result = spawnSync(process.execPath, [entry, ...args.split(" ")], {
      cwd, encoding: "utf8", env: { ...process.env, CODEX_HOME: home, ...env },
    });
    assert.ifError(result.error);
    assert.equal(result.status, success ? 0 : 1, result.stderr || result.stdout);
    return result.stdout + result.stderr;
  }
  return { cwd, home, project, run };
}

test("project install adds a top-level setting without rewriting other TOML or AGENTS.md", t => {
  const { cwd, project, home, run } = fixture(t);
  const config = path.join(project, "config.toml");
  const guidance = path.join(cwd, "AGENTS.md");
  const original = [
    "#:schema https://developers.openai.com/codex/config-schema.json",
    "# preserve comments", "[example]", 'note = """', setting, '"""',
  ].join("\r\n");
  fs.mkdirSync(project);
  fs.writeFileSync(config, original);
  fs.writeFileSync(guidance, "Team instructions");
  run("install");
  assert.equal(parse(read(config)).model_instructions_file, prompt);
  assert.deepEqual(parse(read(config)).example, parse(original).example);
  assert.equal(read(path.join(project, prompt)), read(new URL("../assets/undrift.md", import.meta.url)));
  const agent = parse(read(path.join(project, auditor)));
  assert.equal(agent.name, "drift-auditor");
  assert.ok(agent.description && agent.developer_instructions);
  assert.match(run("status"), /configured/);
  assert.match(run("install", false), /already installed/i);
  fs.appendFileSync(config, "\r\nmore = true");
  run("uninstall");
  assert.equal(read(config), original + "\r\nmore = true");
  assert.equal(read(guidance), "Team instructions");
  assert.equal(fs.existsSync(home), false);
  assert.match(run("status"), /not installed/);
});

test("user lifecycle targets only CODEX_HOME and previews do not write", t => {
  const { home, project, run } = fixture(t);
  run("install --user --dry-run");
  assert.equal(fs.existsSync(home), false);
  run("install --user");
  assert.equal(read(path.join(home, "config.toml")), setting + "\n");
  const installed = path.join(home, prompt);
  fs.unlinkSync(installed);
  assert.match(run("status --user"), /undrift.md: missing/);
  run("update --user --dry-run");
  assert.equal(fs.existsSync(installed), false);
  run("update --user");
  assert.ok(read(installed));
  run("uninstall --user --dry-run");
  assert.ok(read(path.join(home, auditor)));
  run("uninstall --user");
  for (const name of ["config.toml", prompt, auditor, ".undrift.json"]) {
    assert.equal(fs.existsSync(path.join(home, name)), false);
  }
  assert.equal(fs.existsSync(project), false);
});

test("update and uninstall preserve local edits and respect a changed config", t => {
  const { project, run } = fixture(t);
  run("install");
  const config = path.join(project, "config.toml");
  fs.writeFileSync(path.join(project, auditor), "local edits");
  assert.match(run("update"), /Keep locally modified/);
  assert.match(run("status"), /drift-auditor.toml: modified/);
  const custom = 'model_instructions_file = "mine.md"';
  fs.writeFileSync(config, custom);
  run("update", false);
  run("uninstall");
  assert.equal(read(config), custom);
  assert.equal(read(path.join(project, auditor)), "local edits");
  assert.equal(fs.existsSync(path.join(project, prompt)), false);
});

test("refuses ambiguous ownership or malformed TOML before installing anything", t => {
  const { project, run } = fixture(t);
  fs.mkdirSync(project);
  const config = path.join(project, "config.toml");
  for (const text of ['"model_instructions_file" = "mine.md"', 'experimental_instructions_file = "mine.md"', "broken = ["]) {
    fs.writeFileSync(config, text);
    run("install", false);
    assert.deepEqual(fs.readdirSync(project), ["config.toml"]);
    assert.equal(read(config), text);
  }
  fs.writeFileSync(config, "");
  fs.mkdirSync(path.join(project, "agents"));
  fs.writeFileSync(path.join(project, auditor), "mine");
  run("install", false);
  assert.equal(read(config), "");
  assert.equal(read(path.join(project, auditor)), "mine");
  assert.equal(fs.existsSync(path.join(project, prompt)), false);
});

test("a customized reference cannot be left pointing to a removed file", t => {
  const { project, run } = fixture(t);
  run("install");
  const config = path.join(project, "config.toml");
  const installed = read(path.join(project, prompt));
  const references = ["./undrift.md"];
  if (fs.existsSync(path.join(project, "Undrift.md"))) references.push("Undrift.md");
  if (process.platform !== "win32") {
    fs.symlinkSync(prompt, path.join(project, "alias.md"));
    references.push("alias.md");
  }
  for (const reference of references) {
    const custom = `model_instructions_file = "${reference}"`;
    fs.writeFileSync(config, custom);
    assert.match(run("uninstall", false), /customized model_instructions_file/);
    assert.equal(read(config), custom);
    assert.equal(read(path.join(project, prompt)), installed);
  }
  fs.writeFileSync(config, "");
  run("uninstall");
  assert.equal(read(config), "");
});

test("rejects an invalid scope and symlinked destination directories", t => {
  const { home, project, run } = fixture(t);
  run("install --usr", false);
  run("install --user", false, { env: { CODEX_HOME: "relative" } });
  assert.equal(fs.existsSync(project), false);
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  fs.symlinkSync(home, path.join(project, "agents"), "junction");
  run("install", false);
  assert.deepEqual(fs.readdirSync(home), []);
});

test("install and update refuse another agent with the same name before writing", t => {
  const { project, run } = fixture(t);
  const agents = path.join(project, "agents");
  fs.mkdirSync(agents, { recursive: true });
  const other = path.join(agents, "team.toml");
  const team = 'name = "drift-auditor"\ndescription = "Team audit"\ndeveloper_instructions = "Check changes"';
  fs.writeFileSync(other, team);
  assert.match(run("install", false), /drift-auditor.*team.toml/);
  assert.deepEqual(fs.readdirSync(project), ["agents"]);
  assert.deepEqual(fs.readdirSync(agents), ["team.toml"]);
  fs.writeFileSync(other, team.replace("drift-auditor", "team-auditor"));
  run("install");
  fs.writeFileSync(other, team);
  fs.unlinkSync(path.join(project, prompt));
  assert.match(run("update", false), /drift-auditor.*team.toml/);
  assert.equal(fs.existsSync(path.join(project, prompt)), false);
  assert.equal(read(other), team);
  run("uninstall");
  assert.equal(read(other), team);
});

test("a role defined in config.toml cannot shadow the installed auditor", t => {
  const { project, run } = fixture(t);
  fs.mkdirSync(project);
  const config = path.join(project, "config.toml");
  const original = '[agents.drift-auditor]\ndescription = "Team audit"';
  fs.writeFileSync(config, original);
  assert.match(run("install --dry-run", false), /drift-auditor.*config.toml/);
  assert.equal(read(config), original);
});

test("a newer release updates the prompt and an older CLI cannot undo the upgrade", t => {
  const { cwd, project, run } = fixture(t);
  const root = path.resolve(import.meta.dirname, "..");
  const release = path.join(cwd, "release");
  fs.mkdirSync(release);
  for (const dir of ["bin", "assets"]) {
    fs.cpSync(path.join(root, dir), path.join(release, dir), { recursive: true });
  }
  fs.symlinkSync(path.join(root, "node_modules"), path.join(release, "node_modules"), "junction");
  const entry = path.join(release, "bin/cli.js");
  function useRelease(version) {
    fs.writeFileSync(path.join(release, "package.json"), JSON.stringify({ type: "module", version }));
    fs.writeFileSync(path.join(release, "assets", prompt), `Instructions for ${version}`);
  }
  useRelease("0.2.0");
  run("install", true, { entry });
  const installed = path.join(project, prompt);
  assert.equal(read(installed), "Instructions for 0.2.0");
  useRelease("0.10.0");
  run("update", true, { entry });
  assert.equal(read(installed), "Instructions for 0.10.0");
  useRelease("0.2.0");
  assert.match(run("update", false, { entry }), /0\.10\.0.*newer.*0\.2\.0/);
  assert.equal(read(installed), "Instructions for 0.10.0");
  assert.match(run("status", true, { entry }), /0\.10\.0.*configured/);
});

test("a failed manifest write restores the existing config and removes newly installed files", t => {
  const { cwd, project, run } = fixture(t);
  fs.mkdirSync(project);
  const config = path.join(project, "config.toml");
  const original = "# team settings\r\n";
  fs.writeFileSync(config, original);
  // Fail only the final write, after the real config has been updated on disk.
  fs.writeFileSync(path.join(cwd, "fail.mjs"), `
    import fs from "node:fs";
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      if (file.includes(".undrift.json") && fs.readFileSync(".codex/config.toml", "utf8").includes("model_instructions_file")) {
        throw new Error("manifest write failed");
      }
      return write(file, ...args);
    };
  `);
  assert.match(run("install", false, { env: { NODE_OPTIONS: "--import=./fail.mjs" } }), /manifest write failed/);
  assert.equal(read(config), original);
  for (const name of [prompt, auditor, ".undrift.json"]) {
    assert.equal(fs.existsSync(path.join(project, name)), false);
  }
});
