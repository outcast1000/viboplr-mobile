// Home's "Continue from …" card: the listening session another of the user's
// devices left (the Community plugin, through `continuity.onFetch`), matched
// to this phone's library (`continue_match`, src-tauri/src/continuity.rs).
// The rules are pure and tested (src/__tests__/continue.test.ts); the card
// is ContinueCard.tsx.

import { invoke } from "@tauri-apps/api/core";
import { deleteAnswer, getAnswer, putAnswer } from "../plugins/answers";
import { events } from "../plugins/events";
import type { ContinuitySession } from "../types/plugin";

export type { ContinuitySession };

/** How long a plugin may take to hand over its session. */
export const CONTINUITY_TIMEOUT_MS = 10_000;
const DISMISSED_KEY = "vibo.home.continueDismissed";

export interface EntryMatch {
  trackId: number | null;
  by: "server" | "name" | null;
}

export interface ContinuePlan {
  /** The matched tracks, in the session's order: the queue to play. */
  ids: number[];
  /** Where to start in `ids`. */
  startIndex: number;
  /** Into the start track: where the other device paused, else 0. */
  startMs: number;
  /** The start track is the very song the other device was on. */
  sameSong: boolean;
  startTrackId: number;
  startEntry: ContinuitySession["entries"][number];
  available: number;
  total: number;
}

/** A session as a plugin handed it, if it has the shape the card needs. */
export function isSession(v: unknown): v is ContinuitySession {
  const s = v as ContinuitySession | null;
  return (
    !!s &&
    typeof s === "object" &&
    typeof s.deviceId === "string" &&
    typeof s.deviceName === "string" &&
    Array.isArray(s.entries) &&
    s.entries.length > 0 &&
    s.entries.every((e) => e && typeof e.title === "string") &&
    Number.isInteger(s.index) &&
    s.index >= 0 &&
    s.index < s.entries.length
  );
}

/** The newest well-formed session among the plugins' answers. */
export function pickSession(answers: unknown[]): ContinuitySession | null {
  const ok = answers.filter(isSession);
  ok.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return ok[0] ?? null;
}

/** The queue to play from what matched. It starts on the song the other
 *  device was on — from where it paused, when it was paused there. When that
 *  song isn't here, on the next one that is (or the last one before it),
 *  from the top. Null when nothing matched. */
export function continuePlan(session: ContinuitySession, matches: EntryMatch[]): ContinuePlan | null {
  const matched: { entry: number; id: number }[] = [];
  session.entries.forEach((_, i) => {
    const id = matches[i]?.trackId;
    if (id != null) matched.push({ entry: i, id });
  });
  if (matched.length === 0) return null;
  let k = matched.findIndex((m) => m.entry >= session.index);
  if (k < 0) k = matched.length - 1;
  const sameSong = matched[k].entry === session.index;
  const pos = Number(session.positionSecs);
  const startMs = sameSong && session.state === "paused" && Number.isFinite(pos) && pos > 0 ? Math.round(pos * 1000) : 0;
  return {
    ids: matched.map((m) => m.id),
    startIndex: k,
    startMs,
    sameSong,
    startTrackId: matched[k].id,
    startEntry: session.entries[matched[k].entry],
    available: matched.length,
    total: session.entries.length,
  };
}

/** `2:13`, `1:02:03`. */
export function formatClock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** `just now`, `5 min ago`, `3 h ago`. */
export function ago(secs: number): string {
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  return `${Math.floor(secs / 3600)} h ago`;
}

/** The card's second line: where it stopped, how much of it is here, when. */
export function continueSubtitle(session: ContinuitySession, plan: ContinuePlan | null, nowSecs: number): string {
  const parts: string[] = [];
  if (plan) {
    if (plan.startMs > 0) parts.push(`Paused at ${formatClock(plan.startMs / 1000)}`);
    else if (!plan.sameSong) parts.push("That song isn’t on your servers");
    parts.push(plan.available === plan.total ? `${plan.total} ${plan.total === 1 ? "song" : "songs"}` : `${plan.available} of ${plan.total} songs on your servers`);
  } else {
    parts.push("None of these songs are on your servers");
  }
  if (session.updatedAt) parts.push(ago(Math.max(0, nowSecs - session.updatedAt)));
  return parts.join(" · ");
}

/** What "Not now" remembers: this session, so a newer one shows again. */
export function sessionKey(s: ContinuitySession): string {
  return `${s.deviceId}:${s.updatedAt ?? 0}`;
}

export function isDismissed(s: ContinuitySession): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === sessionKey(s);
  } catch (e) {
    console.error("reading the dismissed continue card failed", e);
    return false;
  }
}

export function dismiss(s: ContinuitySession) {
  try {
    localStorage.setItem(DISMISSED_KEY, sessionKey(s));
  } catch (e) {
    console.error("saving the dismissed continue card failed", e);
  }
}

export type Found = { session: ContinuitySession; plan: ContinuePlan | null };

async function match(session: ContinuitySession): Promise<Found> {
  const matches = await invoke<EntryMatch[]>("continue_match", { servers: session.servers ?? [], entries: session.entries });
  return { session, plan: continuePlan(session, matches) };
}

/** The last session a plugin handed over, matched to the library: kept by the
 *  core (#12), so Home draws the card on its first frame. `undefined` until
 *  read. */
let kept: Found | null | undefined;
let keptRead: Promise<Found | null> | null = null;

/** Read the kept session. PluginHost starts it as the app starts; Home waits
 *  for it before drawing what sits below the card. */
export function preloadContinue(): Promise<Found | null> {
  keptRead ??= getAnswer<unknown>("continuity", "session")
    .then((row) => (row && isSession(row.value) ? match(row.value) : null))
    .catch((e) => {
      console.error("reading the kept session to continue failed", e);
      return null;
    })
    .then((found) => {
      // A plugin's answer that came first is newer.
      if (kept === undefined) kept = found;
      return kept;
    });
  return keptRead;
}

/** What the card offers now: the kept session, unless "Not now" put it
 *  away. `undefined` until read. */
export function keptContinue(): Found | null | undefined {
  if (kept === undefined) return undefined;
  return kept && !isDismissed(kept.session) ? kept : null;
}

/** Asks made so far: an answer to an ask overtaken by a newer one is dropped. */
let asks = 0;

/** Ask the plugins for the session now, and keep it. With no plugin
 *  answering (none running yet, or each failed), the kept one stands; an
 *  answer of none forgets it. The store is written only once the session is
 *  matched, so memory and store hold the same one. Resolves to
 *  `keptContinue()` after. */
export async function refreshContinue(): Promise<Found | null | undefined> {
  const ask = ++asks;
  const { answered, sessions } = await events.continuitySessions(CONTINUITY_TIMEOUT_MS);
  if (ask !== asks || !answered) return keptContinue();
  const session = pickSession(sessions);
  if (!session) {
    // Even before the kept one was read: it must not come back next start.
    deleteAnswer("continuity", "session");
    kept = null;
    return null;
  }
  const found = await match(session);
  if (ask !== asks) return keptContinue();
  putAnswer("continuity", "session", session);
  kept = found;
  return keptContinue();
}

/** What the card shows after an ask, given what it shows now. A card on
 *  screen takes the new answer in place, or stays as it is when there is
 *  none (it goes the next time Home opens); with no card on screen, a new one
 *  waits for the next time Home opens, so nothing on Home is pushed down.
 *  Pure — tested. */
export function cardAfterAsk(shown: Found | null, answer: Found | null | undefined): Found | null {
  if (!shown) return null;
  return answer ?? shown;
}
