#!/usr/bin/env node
// Release notes for a tag, from conventional commit subjects since the previous
// tag. The app shows them under "What's new", so only what a listener would
// notice goes in: features and fixes. A stable's notes span since the previous
// stable (what shipped through betas must not vanish); a beta's since the
// previous tag of any kind.
// Usage: node scripts/changelog.mjs v0.2.0   (markdown on stdout)

import { execSync } from "node:child_process";

const git = (args) => execSync(`git ${args}`, { encoding: "utf-8" }).trim();

const tag = process.argv[2];
if (!tag) {
  console.error("Usage: node scripts/changelog.mjs <tag>");
  process.exit(1);
}

const stable = !tag.includes("-");
const tags = git("tag --sort=-v:refname")
  .split("\n")
  .filter(Boolean)
  .filter((t) => t === tag || !stable || !t.includes("-"));
const previous = tags[tags.indexOf(tag) + 1];
const range = previous ? `${previous}..${tag}` : tag;
const subjects = git(`log ${range} --no-merges --pretty=format:%s`).split("\n").filter(Boolean);

const sections = { feat: "New", fix: "Fixed" };
const groups = { feat: [], fix: [] };
for (const s of subjects) {
  const m = /^(feat|fix)(\([^)]*\))?!?:\s*(.+)$/.exec(s);
  if (m) groups[m[1]].push(m[3].charAt(0).toUpperCase() + m[3].slice(1));
}

const out = [];
for (const [type, title] of Object.entries(sections)) {
  if (groups[type].length === 0) continue;
  out.push(`### ${title}`, "", ...groups[type].map((l) => `- ${l}`), "");
}
console.log(out.length ? out.join("\n").trim() : previous ? "Maintenance and internal changes." : "First release.");
