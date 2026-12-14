// Artist photos and album covers from the information plugins. Mobile's own,
// after the desktop's hooks/useImageResolver.ts and useImageCache.ts: when an
// artist or album shows no picture, `Art` asks here; this walks the plugins'
// `imageProviders.onFetch` handlers in order and hands the first image to the
// core, which caches it (entity_image.rs) and serves it through vibo-art.
//
// A lookup every provider answered without an image is recorded by the core
// for a day, so an artist nobody has a photo of shows the placeholder without
// asking again. A lookup that couldn't run (no provider registered yet, a
// provider failing) records nothing: it is tried again next time.

import { invoke } from "@tauri-apps/api/core";
import { events } from "../plugins/events";
import { pluginsStarted } from "../plugins/host";
import type { ImageFetchResult } from "../types/plugin";

export type EntityImageKind = "artist" | "album";

interface EntityImageStatus {
  kind: EntityImageKind;
  name: string;
  artistName: string | null;
  state: "cached" | "none" | "missing";
}

/** How long one provider may take before the next is asked. */
const PROVIDER_TIMEOUT_MS = 30_000;
/** Lookups at once: a screen of artists must not flood the providers. */
const MAX_CONCURRENT = 2;

/** One lookup per entity per session: its answer (true: there is an image
 *  now). Only settled answers stay: a lookup that couldn't finish is dropped,
 *  so the next view asks again. */
const lookups = new Map<string, Promise<boolean>>();
const found = new Set<(key: string) => void>();

let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** The key `Art` and listeners share for an artist or album. */
export function entityImageKey(kind: EntityImageKind, id: number): string {
  return `${kind}/${id}`;
}

/** Hear when an image was found (so every `Art` showing that entity reloads). */
export function onEntityImageFound(fn: (key: string) => void): () => void {
  found.add(fn);
  return () => found.delete(fn);
}

/** What one provider's answer means for the walk. Pure — tested. */
export function readProviderAnswer(
  result: unknown,
): { kind: "image"; url?: string; headers?: Record<string, string>; data?: string } | { kind: "none" } | { kind: "error"; message: string } {
  const r = (result ?? {}) as ImageFetchResult & { url?: unknown; data?: unknown; headers?: unknown; message?: unknown };
  if (r.status === "ok") {
    if (typeof r.url === "string" && r.url) {
      const headers = r.headers && typeof r.headers === "object" ? (r.headers as Record<string, string>) : undefined;
      return { kind: "image", url: r.url, headers };
    }
    if (typeof r.data === "string" && r.data) return { kind: "image", data: r.data };
    return { kind: "error", message: "answered ok without a url or data" };
  }
  if (r.status === "not_found") return { kind: "none" };
  if (r.status === "error") return { kind: "error", message: typeof r.message === "string" ? r.message : "failed" };
  return { kind: "error", message: "gave no answer" };
}

/** `settled`: the answer holds for the session (an image, or a clean "none"). */
type Outcome = { ok: boolean; settled: boolean };

async function lookUp(kind: EntityImageKind, id: number): Promise<Outcome> {
  const status = await invoke<EntityImageStatus>("entity_image_status", { kind, id });
  if (status.state === "cached") return { ok: true, settled: true };
  if (status.state === "none") return { ok: false, settled: true };
  await pluginsStarted();
  const providers = events.imageFetchers(kind);
  if (providers.length === 0) {
    console.info(`[images] no plugin provides ${kind} images now; ${status.name} keeps its placeholder`);
    return { ok: false, settled: false };
  }
  return slot(async () => {
    let failures = 0;
    for (const p of providers) {
      const who = `${p.pluginId}/${p.provider}`;
      let answer: ReturnType<typeof readProviderAnswer>;
      try {
        const args = kind === "album" ? [status.name, status.artistName ?? undefined] : [status.name];
        answer = readProviderAnswer(await withTimeout(Promise.resolve(p.fetch(...args)), PROVIDER_TIMEOUT_MS, who));
      } catch (e) {
        answer = { kind: "error", message: e instanceof Error ? e.message : String(e) };
      }
      if (answer.kind === "none") continue;
      if (answer.kind === "error") {
        failures++;
        console.error(`[images] ${who} failed for ${kind} "${status.name}": ${answer.message}`);
        continue;
      }
      try {
        await invoke("entity_image_save", {
          kind,
          name: status.name,
          artistName: status.artistName,
          url: answer.url ?? null,
          headers: answer.headers ?? null,
          data: answer.data ?? null,
        });
        return { ok: true, settled: true };
      } catch (e) {
        failures++;
        console.error(`[images] keeping ${who}'s image of ${kind} "${status.name}" failed`, e);
      }
    }
    // Only a clean "nobody has one" is remembered: a failure may pass.
    if (failures === 0) {
      await invoke("entity_image_mark_none", { kind, name: status.name, artistName: status.artistName }).catch((e) => {
        console.error(`[images] recording that ${kind} "${status.name}" has no image failed`, e);
      });
    }
    return { ok: false, settled: failures === 0 };
  });
}

/**
 * Find a picture for an artist or album that has none: true when one is
 * cached now (the caller reloads it). Once per entity per session.
 */
export function resolveEntityImage(kind: EntityImageKind, id: number): Promise<boolean> {
  const key = entityImageKey(kind, id);
  let p = lookups.get(key);
  if (!p) {
    p = lookUp(kind, id)
      .then(({ ok, settled }) => {
        if (!settled) lookups.delete(key);
        if (ok) for (const fn of found) fn(key);
        return ok;
      })
      .catch((e) => {
        console.error(`[images] looking up a picture for ${key} failed`, e);
        lookups.delete(key);
        return false;
      });
    lookups.set(key, p);
  }
  return p;
}
