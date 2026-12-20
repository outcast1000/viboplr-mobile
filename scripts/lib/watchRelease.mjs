// Follows a release's GitHub Actions run (.github/workflows/release.yml) until
// it ends, then checks the release itself: published, with its APK. Used by
// `scripts/bump.mjs --watch`. Mobile's own (the desktop's bump has no watch).
//
// It polls `gh` (no webhook): every POLL_MS it reads the run's jobs and prints
// only what changed (a job starting, finishing, or moving to a new step).

import { execFileSync } from "child_process";

export const WORKFLOW = "release.yml";
const POLL_MS = 15_000;
/** How long the run may take to show up after the tag is pushed. */
const APPEAR_MS = 3 * 60_000;
/** The longest a run is followed; it carries on on GitHub after that. */
const TIMEOUT_MS = 90 * 60_000;
/** Consecutive failed `gh` calls before giving up. */
const MAX_GH_FAILURES = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function gh(args, cwd) {
  return execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const ghError = (e) => (e.stderr || e.message || String(e)).toString().trim();

/** `gh run list` rows → the run for this tag (newest first), if any. */
export function findRun(runs, tag, sha) {
  return runs.find((r) => r.headBranch === tag && (!sha || r.headSha === sha)) ?? null;
}

/** One job's state as a short line, e.g. `build: running "Build the APK"`. */
export function jobLine(job) {
  if (job.status === "completed") {
    const mark = job.conclusion === "success" ? "✓" : job.conclusion === "skipped" ? "–" : "✗";
    return `${mark} ${job.name}: ${job.conclusion || "completed"}`;
  }
  if (job.status === "in_progress") {
    const step = (job.steps ?? []).find((s) => s.status === "in_progress");
    return `… ${job.name}: running${step ? ` "${step.name}"` : ""}`;
  }
  return `· ${job.name}: ${job.status}`;
}

/** The lines that changed since `prev` (job name → line). Updates `prev`. */
export function changedLines(prev, jobs) {
  const out = [];
  for (const job of jobs) {
    const line = jobLine(job);
    if (prev.get(job.name) !== line) {
      prev.set(job.name, line);
      out.push(line);
    }
  }
  return out;
}

/** The failed jobs and their failed steps, for the closing report. */
export function failures(jobs) {
  return jobs
    .filter((j) => j.status === "completed" && j.conclusion !== "success" && j.conclusion !== "skipped")
    .map((j) => {
      const steps = (j.steps ?? []).filter((s) => s.conclusion === "failure").map((s) => `"${s.name}"`);
      return `${j.name}${steps.length ? ` (${steps.join(", ")})` : ""}: ${j.conclusion}`;
    });
}

const elapsed = (since) => {
  const s = Math.round((Date.now() - since) / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

/**
 * Follow the release run for `tag` (pushed at `sha`) and the release after it.
 * Resolves true when the run succeeded and the release is published with an
 * APK; false otherwise (the reason printed).
 */
export async function watchRelease({ tag, sha, cwd }) {
  const started = Date.now();
  let ghFailures = 0;
  const call = (args) => {
    try {
      const out = gh(args, cwd);
      ghFailures = 0;
      return out;
    } catch (e) {
      ghFailures += 1;
      console.error(`  ⚠ gh ${args[0]} ${args[1]} failed (${ghFailures}/${MAX_GH_FAILURES}): ${ghError(e)}`);
      if (ghFailures >= MAX_GH_FAILURES) throw new Error(`gh kept failing: ${ghError(e)}`);
      return null;
    }
  };

  console.log(`\nWatching the release run for ${tag} (every ${POLL_MS / 1000} s; Ctrl-C stops watching, not the release)...\n`);

  // 1. Wait for the run the tag push started.
  let run = null;
  try {
    while (!run) {
      const out = call(["run", "list", "--workflow", WORKFLOW, "--limit", "20", "--json", "databaseId,headBranch,headSha,url,status"]);
      if (out) run = findRun(JSON.parse(out), tag, sha);
      if (run) break;
      if (Date.now() - started > APPEAR_MS) {
        console.error(`✗ No ${WORKFLOW} run for ${tag} appeared within ${APPEAR_MS / 60_000} minutes. Check the Actions tab.`);
        return false;
      }
      await sleep(POLL_MS / 3);
    }
  } catch (e) {
    console.error(`✗ Couldn't find the release run: ${e.message}`);
    return false;
  }
  console.log(`  Run: ${run.url}\n`);

  // 2. Follow its jobs until it ends.
  const prev = new Map();
  let view = null;
  try {
    for (;;) {
      const out = call(["run", "view", String(run.databaseId), "--json", "status,conclusion,jobs"]);
      if (out) {
        view = JSON.parse(out);
        for (const line of changedLines(prev, view.jobs ?? [])) console.log(`  [${elapsed(started)}] ${line}`);
        if (view.status === "completed") break;
      }
      if (Date.now() - started > TIMEOUT_MS) {
        console.error(`\n✗ Stopped watching after ${TIMEOUT_MS / 60_000} minutes; the run goes on: ${run.url}`);
        return false;
      }
      await sleep(POLL_MS);
    }
  } catch (e) {
    console.error(`\n✗ Stopped watching: ${e.message}\n  The run goes on: ${run.url}`);
    return false;
  }

  if (view.conclusion !== "success") {
    console.error(`\n✗ The release run ended "${view.conclusion}" after ${elapsed(started)}.`);
    for (const f of failures(view.jobs ?? [])) console.error(`  ${f}`);
    console.error(`  Logs: gh run view ${run.databaseId} --log-failed`);
    console.error(`  ${run.url}`);
    return false;
  }

  // 3. The run passed: is the release out, with its APK?
  let release;
  try {
    release = JSON.parse(gh(["release", "view", tag, "--json", "isDraft,isPrerelease,url,assets"], cwd));
  } catch (e) {
    console.error(`\n✗ The run passed, but reading release ${tag} failed: ${ghError(e)}`);
    return false;
  }
  const apks = (release.assets ?? []).map((a) => a.name).filter((n) => n.endsWith(".apk"));
  if (release.isDraft) {
    console.error(`\n✗ The run passed, but ${tag} is still a draft: ${release.url}`);
    return false;
  }
  if (apks.length === 0) {
    console.error(`\n✗ ${tag} is published, but has no APK: ${release.url}`);
    return false;
  }
  console.log(`\n✓ ${tag} is published${release.isPrerelease ? " as a prerelease (beta channel)" : ""} after ${elapsed(started)}: ${apks.join(", ")}`);
  console.log(`  ${release.url}`);
  return true;
}
