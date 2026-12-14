#!/usr/bin/env node
// Set the app's version everywhere it is written, commit, and tag it.
// Usage: node scripts/bump.mjs 0.2.0          (a release)
//        node scripts/bump.mjs 0.2.0-beta.1   (a beta: a GitHub prerelease,
//                                              offered only on the beta channel)
// Then push the commit and the tag: `git push origin main v<version>`.
// The tag starts .github/workflows/release.yml, which builds the signed APK
// that the in-app updater (src-tauri/src/app_update.rs) installs.
//
// Android orders installs by versionCode, which Tauri makes from major.minor.patch
// only: a beta and its release share one, which Android allows.

import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("Usage: node scripts/bump.mjs <x.y.z or x.y.z-beta.n>");
  process.exit(1);
}

const sh = (cmd) => execSync(cmd, { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] }).trim();

if (sh("git status --porcelain")) {
  console.error("The working tree has changes; commit or stash them first.");
  process.exit(1);
}
if (sh(`git tag -l v${version}`)) {
  console.error(`Tag v${version} already exists.`);
  process.exit(1);
}

function edit(path, fn) {
  const before = readFileSync(path, "utf-8");
  const after = fn(before);
  if (after === before) {
    console.error(`${path}: the version was not found`);
    process.exit(1);
  }
  writeFileSync(path, after);
}

const json = (path, fn) =>
  edit(path, (s) => {
    const o = JSON.parse(s);
    fn(o);
    return JSON.stringify(o, null, 2) + "\n";
  });

// The first "version" key of these two is the app's; a text edit keeps their layout.
const firstVersion = (s) => s.replace(/"version": "[^"]+"/, `"version": "${version}"`);
edit("package.json", firstVersion);
edit("src-tauri/tauri.conf.json", firstVersion);
json("package-lock.json", (o) => {
  o.version = version;
  if (o.packages?.[""]) o.packages[""].version = version;
});
edit("src-tauri/Cargo.toml", (s) => s.replace(/^version = "[^"]+"/m, `version = "${version}"`));
edit("src-tauri/Cargo.lock", (s) =>
  s.replace(/(name = "viboplr-mobile"\r?\nversion = )"[^"]+"/, `$1"${version}"`),
);

sh("git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock");
sh(`git commit -m "release: v${version}"`);
sh(`git tag v${version}`);
console.log(`Committed and tagged v${version}${version.includes("-") ? " (beta)" : ""}.`);
console.log(`Push to release it:  git push origin main v${version}`);
