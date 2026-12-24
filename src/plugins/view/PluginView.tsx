// A plugin's view tree, drawn for a phone: a `plugin_view` information tab
// (the Community tab) and a plugin's settings panel. Mobile's own, after the
// desktop's components/PluginViewRenderer.tsx and pluginViews/pluginViews.tsx,
// for the element kinds the plugins mobile runs use: text, button, layout,
// section, settings-row, toggle, select, confirm, toolbar, progress-bar, tabs,
// search-input, text-input and
// track-row-list (rows act
// through the native bottom sheet, never a menu drawn here). Any other kind is
// drawn as a visible "not on mobile yet" line naming it, never dropped.

import { useEffect, useState } from "react";
import type { PluginViewData, TrackRowItem } from "../../types/plugin";
import { StationArt } from "../../player/StationArt";
import { longPress, showMenu } from "../../ui/menu";
import { sanitizeHTML } from "./htmlSanitize";
import { SkeletonText } from "../../ui/Skeleton";

export type OnViewAction = (actionId: string, data?: unknown) => void;

/** Element kinds this renderer draws. */
export const MOBILE_VIEW_KINDS: ReadonlySet<string> = new Set([
  "text",
  "button",
  "layout",
  "section",
  "settings-row",
  "toggle",
  "select",
  "confirm",
  "track-row-list",
  "spacer",
  "loading",
  "toolbar",
  "progress-bar",
  "tabs",
  "search-input",
  "text-input",
]);

export function PluginView({ node, onAction }: { node: PluginViewData; onAction: OnViewAction }) {
  return (
    <div className="plugin-view">
      <ViewNode node={node} onAction={onAction} />
    </div>
  );
}

function ViewNode({ node, onAction }: { node: PluginViewData; onAction: OnViewAction }) {
  const child = (n: PluginViewData, key?: number) => <ViewNode key={key} node={n} onAction={onAction} />;
  switch (node.type) {
    case "text":
      return <PluginText content={node.content} className={node.className} />;
    case "button":
      return (
        <button
          className={node.variant === "accent" ? "small-btn" : "secondary small-btn"}
          disabled={node.disabled}
          onClick={() => onAction(node.action, node.data)}
        >
          {node.label}
        </button>
      );
    case "layout":
      return (
        <div className={`pv-layout pv-${node.direction}${node.className ? ` ${node.className}` : ""}`}>
          {node.children.map((c, i) => child(c, i))}
        </div>
      );
    case "spacer":
      return <div className="pv-spacer" />;
    case "loading":
      return node.message ? <p className="hint">{node.message}</p> : <SkeletonText lines={3} />;
    case "section":
      return (
        <div className="pv-section">
          <h3 className="pv-section-title">{node.title}</h3>
          <div className="pv-card">{node.children.map((c, i) => child(c, i))}</div>
        </div>
      );
    case "settings-row": {
      const control = node.control ?? node.child;
      return (
        <div className="pv-row">
          <span className="setting-text">
            <span className="item-title">{node.label}</span>
            {node.description && <span className="hint">{node.description}</span>}
          </span>
          {control && child(control)}
        </div>
      );
    }
    case "toggle":
      return (
        <label className={node.disabled ? "pv-row pv-disabled" : "pv-row"}>
          <span className="setting-text">
            <span className="item-title">{node.label}</span>
            {node.description && <span className="hint">{node.description}</span>}
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={node.checked}
            disabled={node.disabled}
            onChange={(e) => onAction(node.action, { value: e.currentTarget.checked })}
          />
        </label>
      );
    case "select":
      return (
        <label className="pv-row pv-select">
          <span className="setting-text">
            <span className="item-title">{node.label}</span>
            {node.description && <span className="hint">{node.description}</span>}
          </span>
          <select value={node.value} onChange={(e) => onAction(node.action, { value: e.currentTarget.value })}>
            {node.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      );
    case "confirm":
      return <PluginConfirm node={node} onAction={onAction} />;
    case "track-row-list":
      return <TrackRowList node={node} onAction={onAction} />;
    case "toolbar":
      // Desktop PluginViewRenderer.tsx "toolbar": a title, buttons, a status line.
      return (
        <div className="pv-toolbar">
          {node.title && <h3 className="pv-section-title">{node.title}</h3>}
          <div className="pv-layout pv-horizontal">
            {node.buttons.map((b, i) => (
              <button
                key={i}
                className={b.variant === "accent" ? "small-btn" : "secondary small-btn"}
                disabled={b.disabled}
                onClick={() => onAction(b.action, b.data)}
              >
                {b.label}
              </button>
            ))}
          </div>
          {node.status && <p className={node.statusVariant === "error" ? "hint warn" : "hint"}>{node.status}</p>}
        </div>
      );
    case "progress-bar": {
      // Desktop PluginProgressBar: value of max, with an optional label.
      const pct = node.max > 0 ? Math.min(100, Math.max(0, (node.value / node.max) * 100)) : 0;
      return (
        <div className="pv-progress">
          <progress value={pct} max={100} aria-label={node.label ?? "Progress"} />
          {node.label && <span className="hint">{node.label}</span>}
        </div>
      );
    }
    case "tabs":
      return (
        <div className="segmented pv-tabs" role="tablist">
          {node.tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === node.activeTab}
              className={t.id === node.activeTab ? "seg on" : "seg"}
              onClick={() => onAction(node.action, { tabId: t.id })}
            >
              {t.label}
              {!!t.count && <span className="chip-count">{t.count}</span>}
            </button>
          ))}
        </div>
      );
    case "search-input":
      return <PluginSearchInput node={node} onAction={onAction} />;
    case "text-input":
      return <PluginTextInput node={node} onAction={onAction} />;
    default:
      return <p className="hint warn">Not shown on mobile yet: a “{node.type}” element.</p>;
  }
}

/** A plugin's text. Its `className` is kept: plugins use the desktop's
 *  design-system names (`ds-muted`, `ds-banner`), styled here too. */
function PluginText({ content, className }: { content: string; className?: string }) {
  const cls = className ? `pv-text ${className}` : "pv-text";
  if (/<[a-zA-Z]/.test(content)) {
    return <div className={cls} dangerouslySetInnerHTML={{ __html: sanitizeHTML(content) }} />;
  }
  return <div className={cls}>{content}</div>;
}

/** Text the user types: the field owns it, and takes the plugin's `value`
 *  only when that changes (a form the plugin cleared). */
function useFieldText(value: string | undefined) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  return [text, setText] as const;
}

function PluginSearchInput({ node, onAction }: { node: Extract<PluginViewData, { type: "search-input" }>; onAction: OnViewAction }) {
  const [text, setText] = useFieldText(node.value);
  return (
    <form
      className="pv-search"
      onSubmit={(e) => {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        onAction(node.action, { query: text });
      }}
    >
      <input
        type="search"
        enterKeyHint="search"
        value={text}
        placeholder={node.placeholder}
        aria-label={node.placeholder ?? "Search"}
        onChange={(e) => {
          setText(e.currentTarget.value);
          if (!node.submitOnly) onAction(node.action, { query: e.currentTarget.value });
        }}
      />
      {node.submitOnly && <button className="small-btn">{node.buttonLabel ?? "Search"}</button>}
    </form>
  );
}

/** Every change goes to `action`, Enter to `<action>:submit` (as on the desktop). */
function PluginTextInput({ node, onAction }: { node: Extract<PluginViewData, { type: "text-input" }>; onAction: OnViewAction }) {
  const [text, setText] = useFieldText(node.value);
  const change = (value: string) => {
    setText(value);
    onAction(node.action, { value });
  };
  if (node.multiline && !node.password) {
    return <textarea rows={node.rows ?? 4} value={text} placeholder={node.placeholder} aria-label={node.placeholder} onChange={(e) => change(e.currentTarget.value)} />;
  }
  return (
    <input
      type={node.password ? "password" : "text"}
      autoCapitalize="off"
      value={text}
      placeholder={node.placeholder}
      aria-label={node.placeholder}
      onChange={(e) => change(e.currentTarget.value)}
      onKeyDown={(e) => e.key === "Enter" && onAction(`${node.action}:submit`, { value: text })}
    />
  );
}

type ConfirmNode = Extract<PluginViewData, { type: "confirm" }>;

/** A plugin's question. A modal that closes only through its own buttons
 *  (CLAUDE.md: never on an outside tap). The tick rides on the payload, as on
 *  the desktop. */
function PluginConfirm({ node, onAction }: { node: ConfirmNode; onAction: OnViewAction }) {
  const [checked, setChecked] = useState(!!node.checkboxDefault);
  const payload = () => {
    if (!node.checkboxLabel) return node.data;
    if (node.data == null) return { checkboxChecked: checked };
    if (typeof node.data === "object" && !Array.isArray(node.data)) return { ...(node.data as object), checkboxChecked: checked };
    return node.data;
  };
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true">
      <div className="modal">
        {node.title && <h2>{node.title}</h2>}
        <p className="pv-confirm-message">{node.message}</p>
        {node.checkboxLabel && (
          <label className="pv-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.currentTarget.checked)} />
            {node.checkboxLabel}
          </label>
        )}
        <div className="modal-actions">
          <button className="secondary" onClick={() => onAction(node.cancelAction, payload())}>
            {node.cancelLabel || "Cancel"}
          </button>
          <button className={node.confirmVariant === "danger" ? "danger" : ""} onClick={() => onAction(node.confirmAction, payload())}>
            {node.confirmLabel || "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}

type RowListNode = Extract<PluginViewData, { type: "track-row-list" }>;

/** Which declared actions a row offers, in the declared order (desktop
 *  pluginViews.tsx `rowActions`). Pure — tested. */
export function rowActions<T extends { id: string }>(declared: T[] | undefined, allowed: string[] | undefined): T[] {
  if (!declared || declared.length === 0) return [];
  if (!allowed) return declared;
  const want = new Set(allowed);
  return declared.filter((a) => want.has(a.id));
}

/** A plugin's rows. A station plays at a tap (a long press has the rest).
 *  Otherwise a tap opens the row when the list says so (its `action`), or shows
 *  the row's actions in the native sheet; a long press always
 *  offers the sheet. The payload is the desktop's for one row. */
function TrackRowList({ node, onAction }: { node: RowListNode; onAction: OnViewAction }) {
  async function sheet(item: TrackRowItem) {
    const actions = rowActions(node.actions, item.actions);
    if (actions.length === 0) return;
    let choice: string | null;
    try {
      choice = await showMenu(item.title, item.subtitle ?? null, actions.map((a) => ({ id: a.id, label: a.label })));
    } catch (e) {
      console.error("opening a plugin row's menu failed", e);
      return;
    }
    if (choice) onAction(choice, { selectedIds: [item.id], itemId: item.id });
  }
  const opens = !!node.openOnClick;
  return (
    <ul className="pv-rows">
      {node.items.map((item) => (
        <li key={item.id}>
          <button
            className="pv-rowbtn"
            onClick={() => ((opens || item.isLive) && item.action ? onAction(item.action, { itemId: item.id }) : void sheet(item))}
            {...longPress(() => void sheet(item))}
          >
            {item.isLive ? (
              <StationArt src={item.imageUrl} className="pv-row-art" />
            ) : (
              item.imageUrl && /^https:\/\//i.test(item.imageUrl) && <img className="pv-row-art" src={item.imageUrl} alt="" loading="lazy" />
            )}
            <span className="pv-row-text">
              <span className="item-title">{item.title}</span>
              {(item.badge || item.subtitle) && (
                <span className="hint">
                  {item.badge && <span className="pv-badge">{item.badge.label}</span>}
                  {item.subtitle}
                </span>
              )}
            </span>
            {item.duration && <span className="hint">{item.duration}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
