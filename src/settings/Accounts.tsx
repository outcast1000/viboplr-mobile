// Settings > Accounts (#12): the plugins that declare an account
// (`contributes.account`), who is signed in to each, and each account's page:
// the app's own header (avatar, name, Sign in / Sign out) above the
// plugin's settings panel.

import { useEffect, useState } from "react";
import { useNav } from "../nav";
import { accountRecords, expiredAccounts, listAccounts, markSignedOut, onAccountsChanged, type Account } from "../plugins/accounts";
import { events } from "../plugins/events";
import { onPluginsChanged, pluginsHaveStarted, pluginsStarted, type LoadedPlugin } from "../plugins/host";
import { PluginPanel } from "../plugins/PluginSettingsPage";
import { usePlayback } from "../player/PlayerContext";
import { ChevronIcon } from "../ui/icons";
import { SkeletonText } from "../ui/Skeleton";

/** The accounts, kept current; `started`: every plugin has had its first start. */
export function useAccounts(): { accounts: Account[]; started: boolean } {
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const [, setTick] = useState(0);
  const [started, setStarted] = useState(pluginsHaveStarted);
  useEffect(() => {
    const offPlugins = onPluginsChanged(setPlugins);
    const offAccounts = onAccountsChanged(() => setTick((t) => t + 1));
    let live = true;
    void pluginsStarted().then(() => live && setStarted(true));
    return () => {
      live = false;
      offPlugins();
      offAccounts();
    };
  }, []);
  return { accounts: listAccounts(plugins, accountRecords(), started), started };
}

/** The Settings index's line on the accounts. Pure — tested. */
export function accountsSummary(accounts: Account[], started: boolean): { text: string; warn: boolean } {
  const expired = Object.values(expiredAccounts(accounts, started));
  if (expired.length > 0) return { text: `Sign in again: ${expired.join(", ")}`, warn: true };
  if (accounts.length === 0) return { text: started ? "No plugin has an account yet" : " ", warn: false };
  return {
    text: accounts.map((a) => (a.status === "signedIn" && a.user ? `${a.label}: ${a.user.name}` : `${a.label}: signed out`)).join(" · "),
    warn: false,
  };
}

/** An account's state in words. Pure — tested. */
export function accountStateLine(a: Pick<Account, "status" | "user" | "label">): string {
  switch (a.status) {
    case "signedIn":
      return a.user ? `Signed in as ${a.user.name}` : "Signed in";
    case "expired":
      return a.user ? `Sign-in expired for ${a.user.name}. Sign in again.` : "Sign-in expired. Sign in again.";
    case "signedOut":
      return "Signed out";
    case null:
      return " ";
  }
}

/** The user's picture, or their initial (or the service's) in the same
 *  circle: a picture that loads late lands on top without moving anything. */
export function AccountAvatar({ account, size = 48 }: { account: Pick<Account, "label" | "user">; size?: number }) {
  const [failed, setFailed] = useState(false);
  const url = account.user?.avatarUrl;
  useEffect(() => setFailed(false), [url]);
  const initial = (account.user?.name ?? account.label).replace(/^@/, "").charAt(0).toUpperCase();
  return (
    <span className="account-avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">
      <span>{initial}</span>
      {url && !failed && (
        <img
          src={url}
          alt=""
          onError={() => {
            console.error(`the avatar of the ${account.label} account didn't load`, url);
            setFailed(true);
          }}
        />
      )}
    </span>
  );
}

/** Settings > Accounts. */
export function AccountsSettings() {
  const nav = useNav();
  const { accounts, started } = useAccounts();
  if (accounts.length === 0) {
    return started ? (
      <p className="hint pad-x">
        No plugin has an account yet. A plugin shows here once it declares its sign-in to Vibo; until then, its sign-in is on its page under Plugins.
      </p>
    ) : (
      <div className="pad-x">
        <SkeletonText lines={2} />
      </div>
    );
  }
  return (
    <ul className="list">
      {accounts.map((a) => (
        <li key={a.pluginId}>
          <button className="item settings-row" disabled={!a.declaration} onClick={() => nav.push({ kind: "account", pluginId: a.pluginId })}>
            <span className="item-art">
              <AccountAvatar account={a} />
            </span>
            <span className="item-text">
              <span className="item-title">{a.label}</span>
              <span className={a.status === "expired" ? "hint warn" : "hint"}>
                {a.declaration && !a.running && started ? "Not running. See Plugins" : accountStateLine(a)}
              </span>
            </span>
            <span className="settings-chevron">
              <ChevronIcon size={18} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One account: the app's header, then the plugin's own settings panel. */
export function AccountPage({ pluginId }: { pluginId: string }) {
  const playback = usePlayback();
  const { accounts, started } = useAccounts();
  const account = accounts.find((a) => a.pluginId === pluginId);
  const [busy, setBusy] = useState(false);

  const run = (actionId: string | undefined, what: string, onFail?: () => void) => {
    if (!account || !actionId) return;
    setBusy(true);
    events
      .runAction(pluginId, actionId, {})
      .catch((e) => {
        console.error(`[plugin:${pluginId}] ${what} ("${actionId}") failed`, e);
        onFail?.();
        playback.showNotice({ kind: "error", text: `${account.label}: ${e instanceof Error ? e.message : String(e)}` });
      })
      .finally(() => setBusy(false));
  };
  /** Signed out from the app: at once, and the plugin is told to forget its
   *  session (also how an expired sign-in the user doesn't want ends). A
   *  signed-in account whose sign-out fails is signed in again, so the user
   *  can retry; an expired one stays dismissed. */
  const signOut = () => {
    const wasSignedIn = account?.status === "signedIn";
    const { undo } = markSignedOut(pluginId);
    run(account?.declaration?.signOutAction, "sign-out", wasSignedIn ? undo : undefined);
  };

  const signedIn = account?.status === "signedIn";
  const expired = account?.status === "expired";
  const canAct = !!account?.declaration && account.running && !busy;
  return (
    <section>
      <div className="page-head">
        <h1>{account?.label ?? (started ? pluginId : " ")}</h1>
      </div>
      {started && !account ? (
        <p className="error pad-x">This plugin no longer has an account.</p>
      ) : (
        <>
          <div className="account-head pad-x">
            <AccountAvatar account={account ?? { label: " " }} size={64} />
            <span className="item-text">
              <span className="item-title">{account?.user?.name ?? account?.label ?? " "}</span>
              <span className={account?.status === "expired" ? "hint warn" : "hint"}>
                {account ? (account.declaration && !account.running && started ? "Not running. See Plugins" : accountStateLine(account)) : " "}
              </span>
            </span>
            <button
              className={signedIn ? "secondary account-action" : "account-action"}
              disabled={!canAct}
              onClick={() => (signedIn ? signOut() : run(account?.declaration?.signInAction, "sign-in"))}
            >
              {signedIn ? "Sign out" : "Sign in"}
            </button>
          </div>
          {expired && (
            <div className="actions pad-x">
              <span className="hint">Not using {account.label} any more?</span>
              <button className="secondary" disabled={!canAct} onClick={signOut}>
                Sign out
              </button>
            </div>
          )}
          {account?.status === "expired" && account.message && <p className="hint warn pad-x">{account.message}</p>}
          <div className="pad-x account-panel">
            <PluginPanel pluginId={pluginId} />
          </div>
        </>
      )}
    </section>
  );
}
