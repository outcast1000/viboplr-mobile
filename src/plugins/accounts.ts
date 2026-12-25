// Plugins' accounts (#12): who is signed in to each plugin's service, for
// Settings > Accounts and the "Sign in again" prompt on Now Playing.
//
// A plugin declares its account in the manifest (`contributes.account`: the
// service's label and the ids of its own sign-in and sign-out actions) and
// reports its state with `api.account.set`. The app never reads a plugin's
// storage or guesses its actions: a plugin that doesn't declare an account
// has none here. The last state is kept in the core's storage row, so the
// Accounts screens draw the last known user before the plugins have started.
//
// Expired: the plugin says so, or reports signed out after signed in without
// the user having run its sign-out action (a revoked token, a rejected
// session). It stays expired until the user signs in again or signs out.

import { invoke } from "@tauri-apps/api/core";
import type { AccountStateInput, AccountUser, PluginManifestAccount } from "../types/plugin";
import { events } from "./events";
import type { LoadedPlugin } from "./host";

export type AccountStatus = "signedIn" | "signedOut" | "expired";

/** What the app keeps for one plugin's account. */
export interface AccountRecord {
  label: string;
  status: AccountStatus;
  user?: AccountUser;
  /** The plugin's reason, for an expired sign-in. */
  message?: string;
}

const OWNER = "__core__";
const KEY = "accounts";

/** A user sign-out counts for this long after the action ran: the report
 *  that follows it is the plugin's answer. */
export const SIGN_OUT_WINDOW_MS = 60_000;

/** The manifest's account, checked; null when absent or malformed (logged). Pure — tested. */
export function declaredAccount(pluginId: string, manifest: { contributes?: Record<string, unknown> }): PluginManifestAccount | null {
  const raw = manifest.contributes?.account;
  if (raw == null) return null;
  const a = raw as Record<string, unknown>;
  const ok = (v: unknown) => typeof v === "string" && v.trim() !== "";
  if (!ok(a.label) || !ok(a.signInAction) || !ok(a.signOutAction)) {
    console.error(`[plugin:${pluginId}] contributes.account needs a label, a signInAction and a signOutAction; ignored`, raw);
    return null;
  }
  return { label: a.label as string, signInAction: a.signInAction as string, signOutAction: a.signOutAction as string };
}

/** The user, checked. A name is required; a picture or page address that
 *  isn't https is left out (logged), never the whole report: the account
 *  still shows who is signed in, with their initial in place of a picture. */
function parseUser(raw: unknown, what: string): AccountUser {
  const u = (raw ?? {}) as Record<string, unknown>;
  if (typeof u.name !== "string" || !u.name.trim()) throw new TypeError(`${what}: user.name is required`);
  const user: AccountUser = { name: u.name.trim() };
  for (const k of ["avatarUrl", "url"] as const) {
    const v = u[k];
    if (v == null) continue;
    if (typeof v !== "string" || !/^https:\/\//i.test(v)) {
      console.error(`${what}: user.${k} must be an https URL; left out`, v);
      continue;
    }
    user[k] = v;
  }
  return user;
}

/** `api.account.set`'s argument, checked; throws a TypeError naming what's wrong. Pure — tested. */
export function parseAccountState(raw: unknown, pluginId?: string): AccountStateInput {
  const what = pluginId ? `[plugin:${pluginId}] account.set` : "account.set";
  const s = (raw ?? {}) as Record<string, unknown>;
  switch (s.state) {
    case "signedIn":
      return { state: "signedIn", user: parseUser(s.user, what) };
    case "signedOut":
      return { state: "signedOut" };
    case "expired": {
      const out: AccountStateInput = { state: "expired" };
      if (s.user != null) out.user = parseUser(s.user, what);
      if (typeof s.message === "string" && s.message.trim()) out.message = s.message.trim();
      return out;
    }
    default:
      throw new TypeError(`${what}: state must be "signedIn", "signedOut" or "expired"`);
  }
}

/** The record after a report. `userSignedOut`: the user ran the sign-out
 *  action just before. Pure — tested. */
export function nextRecord(prev: AccountRecord | undefined, label: string, report: AccountStateInput, userSignedOut: boolean): AccountRecord {
  switch (report.state) {
    case "signedIn":
      return { label, status: "signedIn", user: report.user };
    case "expired": {
      // The user signed out just now: a late "session invalid" from the
      // plugin doesn't bring the warning back.
      if (userSignedOut && prev?.status === "signedOut") return { label, status: "signedOut" };
      const user = report.user ?? prev?.user;
      return { label, status: "expired", ...(user ? { user } : {}), ...(report.message ? { message: report.message } : {}) };
    }
    case "signedOut":
      if (!userSignedOut && prev && (prev.status === "signedIn" || prev.status === "expired")) {
        return { ...prev, label, status: "expired" };
      }
      return { label, status: "signedOut" };
  }
}

let records: Record<string, AccountRecord> = {};
let read: Promise<void> | null = null;
const signOuts = new Map<string, number>();
const listeners = new Set<() => void>();

function publish() {
  for (const fn of listeners) fn();
}

/** Writes one after another, each the store as it is when its turn comes:
 *  the core runs each command on its own thread, so an older snapshot could
 *  otherwise land after a newer one. */
let saving: Promise<void> = Promise.resolve();
let dirty = false;
function save() {
  if (dirty) return;
  dirty = true;
  saving = saving.then(() => {
    dirty = false;
    return invoke<void>("plugin_storage_set", { pluginId: OWNER, key: KEY, value: JSON.stringify(records) }).catch((e) =>
      console.error("saving the plugins' accounts failed", e),
    );
  });
}

/** For tests: resolves once every write asked for so far has landed. */
export function accountsSaved(): Promise<void> {
  return saving;
}

function isRecord(v: unknown): v is AccountRecord {
  const r = v as AccountRecord | null;
  return !!r && typeof r.label === "string" && ["signedIn", "signedOut", "expired"].includes(r.status);
}

/** Read the accounts kept from last run. PluginHost calls it as the app starts. */
export function preloadAccounts(): Promise<void> {
  read ??= invoke<string | null>("plugin_storage_get", { pluginId: OWNER, key: KEY })
    .then((raw) => {
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const kept: Record<string, AccountRecord> = {};
      for (const [id, r] of Object.entries(parsed ?? {})) if (isRecord(r)) kept[id] = r;
      // A report that came in meanwhile is newer.
      records = { ...kept, ...records };
      publish();
    })
    .catch((e) => console.error("reading the plugins' accounts kept from last run failed", e));
  return read;
}

/** A plugin's `account.set`: checked against its declaration, then kept. */
export async function reportAccount(pluginId: string, account: PluginManifestAccount | null, raw: unknown): Promise<void> {
  if (!account) throw new Error("account.set: declare the account in the manifest first (contributes.account)");
  const report = parseAccountState(raw, pluginId);
  await preloadAccounts();
  const at = signOuts.get(pluginId);
  const userSignedOut = at != null && Date.now() - at < SIGN_OUT_WINDOW_MS;
  if (report.state !== "expired") signOuts.delete(pluginId);
  records = { ...records, [pluginId]: nextRecord(records[pluginId], account.label, report, userSignedOut) };
  save();
  publish();
}

// Any run of a plugin's declared sign-out action is the user's: from the
// account page's header or the plugin's own panel.
const declarations = new Map<string, PluginManifestAccount>();
events.observeActions((pluginId, actionId) => {
  if (declarations.get(pluginId)?.signOutAction === actionId) signOuts.set(pluginId, Date.now());
});

/** The host tells which plugins declare an account (as they load). A plugin
 *  that loads without one (an update dropped it) has its kept account
 *  forgotten: nothing could clear it any more. */
export function setDeclaration(pluginId: string, account: PluginManifestAccount | null) {
  if (account) {
    declarations.set(pluginId, account);
    return;
  }
  declarations.delete(pluginId);
  void preloadAccounts().then(() => {
    if (!records[pluginId]) return;
    const { [pluginId]: _gone, ...rest } = records;
    records = rest;
    save();
    publish();
  });
}

/** The user signs out of an account from the app: it is signed out at once,
 *  whatever the plugin reports next (an expired sign-in the user doesn't
 *  want back ends here too). */
export function markSignedOut(pluginId: string): { undo: () => void } {
  signOuts.set(pluginId, Date.now());
  const prev = records[pluginId];
  if (!prev || prev.status === "signedOut") return { undo: () => {} };
  const mine: AccountRecord = { label: prev.label, status: "signedOut" };
  records = { ...records, [pluginId]: mine };
  save();
  publish();
  return {
    // The plugin's sign-out failed: back to what it was, unless the plugin
    // has reported since.
    undo: () => {
      signOuts.delete(pluginId);
      if (records[pluginId] !== mine) return;
      records = { ...records, [pluginId]: prev };
      save();
      publish();
    },
  };
}

/** The plugins whose sign-in expired, to their label: among the accounts
 *  listed, only those whose plugin runs (its prompt can be acted on), or,
 *  while the plugins start, last run's. Pure — tested. */
export function expiredAccounts(accounts: Account[], started: boolean): Record<string, string> {
  return Object.fromEntries(
    accounts.filter((a) => a.status === "expired" && (a.running || !started)).map((a) => [a.pluginId, a.label]),
  );
}

export function accountRecords(): Record<string, AccountRecord> {
  return records;
}

export function onAccountsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** One account as the screens draw it. `status` is null while there is no
 *  report yet (the plugin hasn't said, this run or before). */
export interface Account {
  pluginId: string;
  label: string;
  status: AccountStatus | null;
  user?: AccountUser;
  message?: string;
  declaration: PluginManifestAccount | null;
  /** Running, so its actions can be run. */
  running: boolean;
}

/** The accounts to list: every plugin that declares one, with what was kept
 *  for it; while the plugins are still starting, also last run's accounts
 *  whose plugin hasn't loaded yet. Pure — tested. */
export function listAccounts(
  plugins: Pick<LoadedPlugin, "id" | "status" | "rules">[],
  kept: Record<string, AccountRecord>,
  started: boolean,
): Account[] {
  const out: Account[] = [];
  const seen = new Set<string>();
  for (const p of plugins) {
    const declaration = declaredAccount(p.id, p.rules.manifest);
    if (!declaration) continue;
    seen.add(p.id);
    const r = kept[p.id];
    out.push({
      pluginId: p.id,
      label: declaration.label,
      status: r?.status ?? null,
      ...(r?.user ? { user: r.user } : {}),
      ...(r?.message ? { message: r.message } : {}),
      declaration,
      running: p.status.state === "active",
    });
  }
  if (!started) {
    for (const [id, r] of Object.entries(kept)) {
      if (seen.has(id)) continue;
      out.push({ pluginId: id, label: r.label, status: r.status, ...(r.user ? { user: r.user } : {}), ...(r.message ? { message: r.message } : {}), declaration: null, running: false });
    }
  }
  return out;
}

/** For tests. */
export function resetAccounts() {
  records = {};
  read = Promise.resolve();
  signOuts.clear();
  declarations.clear();
}
