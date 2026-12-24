// The plugins' last answers, kept by the core (src-tauri/src/plugin_answers.rs)
// so a screen draws them on its first frame and asks the plugin again in the
// background (#12, part 1). The information tabs keep theirs in the
// information store; this is for the rest:
//   - "continuity": the Continue card's session (key "session");
//   - "np_line": a Now Playing line's text for a song (key `lineKey(…)`);
//   - "np_lines": the lines the plugins registered last run (key "registered"),
//     so Now Playing reserves their space before the plugins have started;
//   - "home_shelf": a plugin's Home shelf (Live radio's, key "live-radio" or
//     "live-radio:popular"), so Home draws it before the plugin has started (#9).

import { invoke } from "@tauri-apps/api/core";

export type AnswerKind = "continuity" | "np_line" | "np_lines" | "home_shelf";

export interface KeptAnswer<T = unknown> {
  key: string;
  value: T;
  /** Unix seconds. */
  fetchedAt: number;
}

export async function getAnswers<T = unknown>(kind: AnswerKind, keys: string[]): Promise<KeptAnswer<T>[]> {
  if (keys.length === 0) return [];
  return invoke<KeptAnswer<T>[]>("plugin_answers_get", { kind, keys });
}

export async function getAnswer<T = unknown>(kind: AnswerKind, key: string): Promise<KeptAnswer<T> | null> {
  return (await getAnswers<T>(kind, [key]))[0] ?? null;
}

/** Keep an answer. Nobody waits on it: a failure is logged. */
export function putAnswer(kind: AnswerKind, key: string, value: unknown): void {
  invoke("plugin_answers_put", { kind, key, value }).catch((e) => console.error(`keeping the plugin answer ${kind}/${key} failed`, e));
}

/** Forget an answer. Nobody waits on it: a failure is logged. */
export function deleteAnswer(kind: AnswerKind, key: string): void {
  invoke("plugin_answers_delete", { kind, key }).catch((e) => console.error(`forgetting the plugin answer ${kind}/${key} failed`, e));
}

/** Whether an answer fetched at `fetchedAt` (Unix seconds) is younger than
 *  `maxAgeMs` at `nowMs`. Pure — tested. */
export function isFresh(fetchedAt: number, maxAgeMs: number, nowMs: number): boolean {
  return nowMs - fetchedAt * 1000 < maxAgeMs;
}
