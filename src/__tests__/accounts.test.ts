import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: { pluginId: string; key: string; value?: string }) => {
    const k = `${args.pluginId}/${args.key}`;
    if (cmd === "plugin_storage_get") return store.get(k) ?? null;
    if (cmd === "plugin_storage_set") store.set(k, args.value!);
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import {
  accountRecords,
  accountsSaved,
  declaredAccount,
  expiredAccounts,
  markSignedOut,
  listAccounts,
  nextRecord,
  parseAccountState,
  reportAccount,
  resetAccounts,
  setDeclaration,
} from "../plugins/accounts";
import { events } from "../plugins/events";
import { accountStateLine, accountsSummary } from "../settings/Accounts";
import type { LoadedPlugin } from "../plugins/host";

const DECL = { label: "Last.fm", signInAction: "connect", signOutAction: "disconnect" };
const RJ = { name: "rj", url: "https://www.last.fm/user/rj" };

function plugin(id: string, account?: unknown, state: "active" | "failed" = "active"): Pick<LoadedPlugin, "id" | "status" | "rules"> {
  return {
    id,
    status: state === "active" ? { state, activateMs: 1 } : { state, error: "x" },
    rules: { manifest: { contributes: account ? { account } : {} } } as unknown as LoadedPlugin["rules"],
  };
}

beforeEach(() => {
  store.clear();
  resetAccounts();
});

describe("the account declaration", () => {
  it("reads contributes.account, and ignores one that misses a field", () => {
    expect(declaredAccount("lastfm", { contributes: { account: DECL } })).toEqual(DECL);
    expect(declaredAccount("x", {})).toBeNull();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(declaredAccount("x", { contributes: { account: { label: "X", signInAction: "in" } } })).toBeNull();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("account.set's argument", () => {
  it("takes the three states", () => {
    expect(parseAccountState({ state: "signedIn", user: { name: " rj ", url: RJ.url } })).toEqual({ state: "signedIn", user: RJ });
    expect(parseAccountState({ state: "signedOut", user: RJ })).toEqual({ state: "signedOut" });
    expect(parseAccountState({ state: "expired", message: "Session revoked" })).toEqual({ state: "expired", message: "Session revoked" });
  });

  it("refuses what it can't draw, naming the field", () => {
    expect(() => parseAccountState({ state: "on" })).toThrow(/state must be/);
    expect(() => parseAccountState({ state: "signedIn" })).toThrow(/user.name/);
  });
});

describe("a picture or page address that isn't https", () => {
  it("is left out, logged, and the rest of the report stands", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(parseAccountState({ state: "signedIn", user: { name: "rj", avatarUrl: "http://x/a.png", url: RJ.url } }, "lastfm")).toEqual({
      state: "signedIn",
      user: RJ,
    });
    expect(parseAccountState({ state: "signedIn", user: { name: "a", url: "javascript:alert(1)" } })).toEqual({ state: "signedIn", user: { name: "a" } });
    expect(err).toHaveBeenCalledWith(expect.stringContaining("[plugin:lastfm] account.set: user.avatarUrl"), "http://x/a.png");
    err.mockRestore();
  });
});

describe("the account after a report", () => {
  const signedIn = nextRecord(undefined, "Last.fm", { state: "signedIn", user: RJ }, false);

  it("signed out after signed in, without the user's sign-out, is expired and keeps the user", () => {
    expect(nextRecord(signedIn, "Last.fm", { state: "signedOut" }, false)).toEqual({ label: "Last.fm", status: "expired", user: RJ });
  });

  it("the user's own sign-out is signed out", () => {
    expect(nextRecord(signedIn, "Last.fm", { state: "signedOut" }, true)).toEqual({ label: "Last.fm", status: "signedOut" });
  });

  it("never signed in is signed out, not expired", () => {
    expect(nextRecord(undefined, "Last.fm", { state: "signedOut" }, false).status).toBe("signedOut");
    expect(nextRecord({ label: "Last.fm", status: "signedOut" }, "Last.fm", { state: "signedOut" }, false).status).toBe("signedOut");
  });

  it("stays expired at the next start's signed out, until signed in again or the user signs out", () => {
    const expired = nextRecord(signedIn, "Last.fm", { state: "signedOut" }, false);
    expect(nextRecord(expired, "Last.fm", { state: "signedOut" }, false).status).toBe("expired");
    expect(nextRecord(expired, "Last.fm", { state: "signedOut" }, true).status).toBe("signedOut");
    expect(nextRecord(expired, "Last.fm", { state: "signedIn", user: RJ }, false).status).toBe("signedIn");
  });

  it("the plugin's own expired keeps the last user and its reason", () => {
    expect(nextRecord(signedIn, "Last.fm", { state: "expired", message: "Session revoked" }, false)).toEqual({
      label: "Last.fm",
      status: "expired",
      user: RJ,
      message: "Session revoked",
    });
  });
});

describe("reporting an account", () => {
  it("needs the manifest's declaration", async () => {
    await expect(reportAccount("x", null, { state: "signedOut" })).rejects.toThrow(/contributes.account/);
  });

  it("is kept in the core's storage", async () => {
    await reportAccount("lastfm", DECL, { state: "signedIn", user: RJ });
    await accountsSaved();
    expect(JSON.parse(store.get("__core__/accounts")!)).toEqual({ lastfm: { label: "Last.fm", status: "signedIn", user: RJ } });
  });

  it("a sign-out run through the declared action is the user's; a drop is expired", async () => {
    setDeclaration("lastfm", DECL);
    await reportAccount("lastfm", DECL, { state: "signedIn", user: RJ });
    await reportAccount("lastfm", DECL, { state: "signedOut" });
    expect(accountRecords().lastfm.status).toBe("expired");

    await reportAccount("lastfm", DECL, { state: "signedIn", user: RJ });
    events.addAction("lastfm", "disconnect", () => reportAccount("lastfm", DECL, { state: "signedOut" }));
    await events.runAction("lastfm", "disconnect", {});
    expect(accountRecords().lastfm.status).toBe("signedOut");
    events.drop("lastfm");
  });
});

describe("the accounts listed", () => {
  const kept = { lastfm: { label: "Last.fm", status: "signedIn" as const, user: RJ }, gone: { label: "Gone", status: "signedOut" as const } };

  it("only plugins that declare an account, with what was kept", () => {
    const list = listAccounts([plugin("lastfm", DECL), plugin("lyrics")], kept, true);
    expect(list.map((a) => [a.pluginId, a.status, a.user?.name, a.running])).toEqual([["lastfm", "signedIn", "rj", true]]);
  });

  it("while the plugins start, last run's accounts draw too", () => {
    const list = listAccounts([], kept, false);
    expect(list.map((a) => [a.pluginId, a.label, a.declaration])).toEqual([
      ["lastfm", "Last.fm", null],
      ["gone", "Gone", null],
    ]);
  });

  it("a plugin with no report yet has no state", () => {
    expect(listAccounts([plugin("lastfm", DECL, "failed")], {}, true)[0]).toMatchObject({ status: null, running: false });
  });
});

describe("Settings' lines on accounts", () => {
  const a = (status: "signedIn" | "signedOut" | "expired" | null, label = "Last.fm") =>
    ({ pluginId: label, label, status, user: RJ, declaration: DECL, running: true }) as const;

  it("an expired sign-in asks to sign in again, in the warning colour", () => {
    expect(accountsSummary([a("signedIn", "Community"), a("expired")], true)).toEqual({ text: "Sign in again: Last.fm", warn: true });
  });

  it("names who is signed in to what", () => {
    expect(accountsSummary([a("signedIn"), a("signedOut", "Community")], true).text).toBe("Last.fm: rj · Community: signed out");
  });

  it("says when no plugin has an account, once the plugins have started", () => {
    expect(accountsSummary([], true).text).toBe("No plugin has an account yet");
    expect(accountsSummary([], false).text).toBe(" ");
  });

  it("states each account", () => {
    expect(accountStateLine(a("signedIn"))).toBe("Signed in as rj");
    expect(accountStateLine(a("expired"))).toMatch(/expired.*Sign in again/);
    expect(accountStateLine(a("signedOut"))).toBe("Signed out");
  });
});

describe("clearing an expired sign-in", () => {
  it("the user signs out from the app: signed out at once, and the plugin's next report doesn't bring it back", async () => {
    await reportAccount("lastfm", DECL, { state: "signedIn", user: RJ });
    await reportAccount("lastfm", DECL, { state: "signedOut" });
    expect(accountRecords().lastfm.status).toBe("expired");
    markSignedOut("lastfm");
    expect(accountRecords().lastfm.status).toBe("signedOut");
    await reportAccount("lastfm", DECL, { state: "signedOut" });
    expect(accountRecords().lastfm.status).toBe("signedOut");
  });

  it("a plugin that loads without an account any more has its kept one forgotten", async () => {
    await reportAccount("lastfm", DECL, { state: "expired" });
    setDeclaration("lastfm", null);
    await Promise.resolve();
    await Promise.resolve();
    expect(accountRecords().lastfm).toBeUndefined();
  });

  it("prompts only for a plugin that runs, or, while the plugins start, last run's", () => {
    const kept = { lastfm: { label: "Last.fm", status: "expired" as const } };
    expect(expiredAccounts(listAccounts([plugin("lastfm", DECL)], kept, true), true)).toEqual({ lastfm: "Last.fm" });
    expect(expiredAccounts(listAccounts([plugin("lastfm", DECL, "failed")], kept, true), true)).toEqual({});
    expect(expiredAccounts(listAccounts([plugin("lastfm")], kept, true), true)).toEqual({});
    expect(expiredAccounts(listAccounts([], kept, false), false)).toEqual({ lastfm: "Last.fm" });
  });
});

describe("after Copilot's review", () => {
  it("a late expired report doesn't undo the user's sign-out", () => {
    expect(nextRecord({ label: "Last.fm", status: "signedOut" }, "Last.fm", { state: "expired" }, true)).toEqual({ label: "Last.fm", status: "signedOut" });
  });

  it("a failed sign-out puts the account back, unless the plugin reported since", async () => {
    await reportAccount("lastfm", DECL, { state: "signedIn", user: RJ });
    markSignedOut("lastfm").undo();
    expect(accountRecords().lastfm).toMatchObject({ status: "signedIn", user: RJ });

    const { undo } = markSignedOut("lastfm");
    await reportAccount("lastfm", DECL, { state: "signedOut" });
    undo();
    expect(accountRecords().lastfm.status).toBe("signedOut");
  });

  it("saves land in order, the last one being the store as it is now", async () => {
    await reportAccount("a", { ...DECL, label: "A" }, { state: "signedIn", user: RJ });
    await reportAccount("b", { ...DECL, label: "B" }, { state: "signedIn", user: RJ });
    markSignedOut("a");
    await accountsSaved();
    const saved = JSON.parse(store.get("__core__/accounts")!);
    expect([saved.a.status, saved.b.status]).toEqual(["signedOut", "signedIn"]);
  });
});
