#!/usr/bin/env node
// Modelled on ViboPLR scripts/bump.mjs @ b0749ef0: the same steps, less the
// desktop's own (libmpv, the website, screenshots, the code count, the smoke
// test reminder).
//
// Usage: node scripts/bump.mjs [0.3.0] [--autocommit [--watch]]
//
// With no version argument: bumps patch (0.3.0 -> 0.3.1), or the prerelease
// counter when the current version is a beta (0.3.1-beta.1 -> 0.3.1-beta.2).
//
// Release orchestrator:
//   1. Runs CI checks (typecheck, Rust tests, TS tests) — aborts on failure
//   2. Bumps the version in package.json, package-lock.json, tauri.conf.json,
//      Cargo.toml, and syncs Cargo.lock
//   3. Warns when a bundled plugin with a release feed (Community) is behind
//      its latest release
//   4. Commits, tags, and pushes (with --autocommit); otherwise prints the commands
//   5. With --watch (needs --autocommit): follows the release run on GitHub
//      until it ends, then checks the release is published with its APK
//      (scripts/lib/watchRelease.mjs). Exits non-zero when it didn't.
//
// The pushed tag starts .github/workflows/release.yml, which builds the signed
// APK that the in-app updater (src-tauri/src/app_update.rs) installs.
//
// BETA releases: a hyphenated version (e.g. 0.3.1-beta.1) is published as a
// GitHub PRERELEASE, offered only on the beta channel. Betas may be cut from
// any branch; stable releases must be cut from main.
//
// Android orders installs by versionCode, which Tauri makes from major.minor.patch
// only: a beta and its release share one, which Android allows.
//
// Unlike the desktop's, it refuses a working tree with changes: the release
// commit holds the version bump and nothing else.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { execSync } from "child_process";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { nextVersion } from "./lib/version.mjs";
import { watchRelease } from "./lib/watchRelease.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const autocommit = args.includes("--autocommit");
const watch = args.includes("--watch");
let version = args.find((a) => !a.startsWith("--"));

function git(cmd) {
  return execSync(`git ${cmd}`, { cwd: root, encoding: "utf-8" }).trim();
}

if (watch && !autocommit) {
  console.error("✗ --watch follows the release this script pushes, so it needs --autocommit.");
  process.exit(1);
}
const unknown = args.filter((a) => a.startsWith("--") && a !== "--autocommit" && a !== "--watch");
if (unknown.length) {
  console.error(`✗ Unknown option ${unknown.join(", ")}. Usage: node scripts/bump.mjs [x.y.z] [--autocommit [--watch]]`);
  process.exit(1);
}

if (version && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) {
  console.error(`Invalid version "${version}" — expected x.y.z or x.y.z-suffix (e.g. 0.3.1-beta.1)`);
  process.exit(1);
}

// No version given: bump patch, or the prerelease counter when the current
// version is itself a prerelease.
if (!version) {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  try {
    version = nextVersion(pkg.version);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
  console.log(`No version specified, bumping ${version.includes("-") ? "prerelease" : "patch"}: ${pkg.version} -> ${version}`);
}

// Hyphen = prerelease = beta channel (mirrors the release.yml prerelease guard).
const isBeta = version.includes("-");
if (isBeta) console.log(`BETA release ${version}: published as a GitHub prerelease, for the beta channel only.\n`);

if (git("status --porcelain")) {
  console.error("✗ The working tree has changes; commit or stash them first.");
  process.exit(1);
}
if (git(`tag -l v${version}`)) {
  console.error(`✗ Tag v${version} already exists.`);
  process.exit(1);
}

// Stable releases MUST come from main; betas may be cut from any branch.
const currentBranch = git("rev-parse --abbrev-ref HEAD");
if (!isBeta && currentBranch !== "main") {
  console.error(`✗ Stable releases must be cut from main (currently on "${currentBranch}").`);
  console.error(`  Use a hyphenated version (e.g. ${version}-beta.1) for a branch beta.`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Step 1 — Run CI checks
// ---------------------------------------------------------------------------

console.log("Running CI checks...\n");

const checks = [
  { label: "TypeScript typecheck", cmd: "npx tsc --noEmit" },
  // --locked, as the release workflow runs it: a stale Cargo.lock fails here
  // instead of being rewritten and swept into the release commit.
  { label: "Rust tests", cmd: "cargo test --locked", cwd: resolve(root, "src-tauri") },
  { label: "TypeScript tests", cmd: "npm test" },
];

for (const check of checks) {
  console.log(`  ${check.label}...`);
  try {
    execSync(check.cmd, { cwd: check.cwd || root, encoding: "utf-8", stdio: "pipe" });
    console.log(`  ✓ ${check.label} passed`);
  } catch (e) {
    console.error(`\n✗ ${check.label} failed:\n`);
    console.error(e.stdout || e.stderr || e.message);
    process.exit(1);
  }
}

console.log("\n✓ All checks passed\n");

// ---------------------------------------------------------------------------
// Step 2 — Bump version in source files
// ---------------------------------------------------------------------------

console.log(`Bumping version to ${version}...\n`);

const versionFiles = [
  // The first "version" key of package.json and tauri.conf.json is the app's;
  // a text edit keeps their layout.
  { path: "package.json", replace: (s) => s.replace(/"version":\s*"[^"]*"/, `"version": "${version}"`) },
  { path: "src-tauri/tauri.conf.json", replace: (s) => s.replace(/"version":\s*"[^"]*"/, `"version": "${version}"`) },
  { path: "src-tauri/Cargo.toml", replace: (s) => s.replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`) },
  {
    path: "package-lock.json",
    replace: (s) => {
      const o = JSON.parse(s);
      o.version = version;
      if (o.packages?.[""]) o.packages[""].version = version;
      return JSON.stringify(o, null, 2) + "\n";
    },
  },
];

// What each file held before, so a failure part-way puts them all back and the
// next run doesn't meet a half-bumped, dirty tree.
const CARGO_LOCK = "src-tauri/Cargo.lock";
const originals = new Map(
  [...versionFiles.map((f) => f.path), CARGO_LOCK].map((path) => [path, readFileSync(resolve(root, path), "utf8")]),
);

function restoreVersionFiles(why) {
  console.error(`\n✗ ${why}`);
  for (const [path, text] of originals) {
    try {
      writeFileSync(resolve(root, path), text);
    } catch (e) {
      console.error(`  ✗ Couldn't restore ${path}: ${e.message}`);
    }
  }
  console.error("  The version files are back as they were; nothing was committed.");
  process.exit(1);
}

try {
  for (const { path, replace } of versionFiles) {
    const after = replace(originals.get(path));
    if (after === originals.get(path)) throw new Error(`No version found to replace in ${path}`);
    writeFileSync(resolve(root, path), after);
    console.log(`✓ ${path} → ${version}`);
  }
  // Sync Cargo.lock with the bumped Cargo.toml. The release workflow runs
  // `cargo test --locked`, which refuses a stale lock.
  console.log("  Syncing Cargo.lock...");
  execSync("cargo update --workspace", { cwd: resolve(root, "src-tauri"), stdio: "pipe" });
  console.log(`✓ ${CARGO_LOCK}`);
} catch (e) {
  restoreVersionFiles(`Bumping the version failed: ${(e.stderr || e.message).toString().trim()}`);
}

// ---------------------------------------------------------------------------
// Step 3 — Are the bundled plugins with a release feed (Community) current?
//
// The app ships a copy of each (src-tauri/bundled-plugins/); users get newer
// releases through the self-update anyway, but a fresh install starts from
// the bundled one, so say so when it is behind. Never fatal.
// ---------------------------------------------------------------------------

console.log("\nChecking bundled plugins against their releases...\n");

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

const pluginsDir = resolve(root, "src-tauri/bundled-plugins");
for (const id of readdirSync(pluginsDir).filter((d) => existsSync(resolve(pluginsDir, d, "manifest.json")))) {
  try {
    const manifest = JSON.parse(readFileSync(resolve(pluginsDir, id, "manifest.json"), "utf8"));
    const repo = /github\.com\/([^/]+\/[^/]+)\/releases\//.exec(manifest.updateUrl ?? "")?.[1];
    if (!repo) {
      console.log(`  ${id} ${manifest.version}: no release feed (updates with the app)`);
      continue;
    }
    const latest = execSync(`gh release view --repo ${repo} --json tagName --jq .tagName`, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .replace(/^v/, "");
    if (compareVersions(latest, manifest.version) > 0) {
      console.log(`⚠ ${id} ${manifest.version} is bundled; ${repo} has released ${latest}.`);
      console.log(`  Refresh src-tauri/bundled-plugins/${id}/ from its release and update its row in UPSTREAM.md.`);
    } else {
      console.log(`✓ ${id} ${manifest.version} is ${repo}'s latest release`);
    }
  } catch (e) {
    console.error(`⚠ Couldn't check ${id} against its release (release continues):\n${(e.stderr || e.message).toString().trim()}`);
  }
}

// ---------------------------------------------------------------------------
// Step 4 — Git operations
// ---------------------------------------------------------------------------

// Where the release goes. main pushes to main. Another branch (a beta) is
// pushed by its own name, or to its upstream when that is a branch other than
// main: a feature branch made from origin/main tracks it, and pushing it there
// would land its unreviewed commits on main.
function originUpstreamBranch() {
  try {
    const upstream = execSync("git rev-parse --abbrev-ref --symbolic-full-name @{u}", {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return upstream.startsWith("origin/") ? upstream.slice("origin/".length) : null;
  } catch (e) {
    // No upstream configured: push the branch by its own name.
    console.log(`  (${currentBranch} has no upstream on origin; it is pushed by name)`);
    return null;
  }
}
const upstream = currentBranch === "main" ? "main" : originUpstreamBranch();
const pushTarget = upstream && (currentBranch === "main" || upstream !== "main") ? upstream : currentBranch;
const pushCmd =
  pushTarget === currentBranch ? `git push origin ${currentBranch} v${version}` : `git push origin HEAD:${pushTarget} v${version}`;
const files = "package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock";

if (autocommit) {
  console.log("\nCommitting and tagging...\n");
  const steps = [
    { label: "Staging changes...", cmd: `git add ${files}`, done: "staged the version files" },
    { label: "Creating release commit...", cmd: `git commit -m "release: v${version}"`, done: `committed "release: v${version}"` },
    { label: "Tagging release...", cmd: `git tag v${version}`, done: `tagged v${version}` },
    { label: "Pushing to origin...", cmd: pushCmd, done: "pushed" },
  ];
  const finished = [];
  for (const step of steps) {
    console.log(step.label);
    console.log(`  $ ${step.cmd}`);
    try {
      // stderr into stdout so all git output is shown (git push writes to stderr).
      const output = execSync(`${step.cmd} 2>&1`, { cwd: root, encoding: "utf8" }).trim();
      if (output) console.log(`  ${output.replace(/\n/g, "\n  ")}`);
      console.log();
      finished.push(step.done);
    } catch (e) {
      console.error(`\n✗ ${step.label.replace(/\.\.\.$/, "")} failed:\n${(e.stdout || e.stderr || e.message).toString().trim()}\n`);
      console.error(finished.length ? `  Already done: ${finished.join(", ")}.` : "  Nothing was committed or tagged.");
      const left = steps.slice(steps.indexOf(step)).map((s) => `    ${s.cmd}`);
      console.error(`  To finish by hand, once the cause is fixed:\n${left.join("\n")}`);
      process.exit(1);
    }
  }
  console.log(`Done! Released v${version}${isBeta ? " (beta prerelease)" : ""}.`);
  console.log("The release workflow now tests, builds the signed APK and publishes it.");
  if (watch) {
    const ok = await watchRelease({ tag: `v${version}`, sha: git("rev-parse HEAD"), cwd: root });
    process.exit(ok ? 0 : 1);
  } else {
    console.log("Re-run with --watch next time to follow it here.");
  }
} else {
  console.log(`\nFiles updated. To commit, tag and release:\n`);
  console.log(`  git add ${files}`);
  console.log(`  git commit -m "release: v${version}"`);
  console.log(`  git tag v${version}`);
  console.log(`  ${pushCmd}`);
  console.log(`\nOr re-run with --autocommit to do this automatically.`);
}
