// A plugin's view tree, drawn for a phone: a `plugin_view` information tab
// (the Community tab) and a plugin's settings panel. Mobile's own, after the
// desktop's components/PluginViewRenderer.tsx and pluginViews/pluginViews.tsx,
// for the element kinds the plugins mobile runs use: text, button, layout,
// section, settings-row, toggle, select, confirm, toolbar, progress-bar and
// track-row-list (rows act
// through the native bottom sheet, never a menu drawn here). Any other kind is
// drawn as a visible "not on mobile yet" line naming it, never dropped.

import { useState } from "react";
import type { PluginViewData, TrackRowItem } from "../../types/plugin";
import { longPress, showMenu } from "../../ui/menu";
import { sanitizeHTML } from "./htmlSanitize";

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
      return <p className="hint">{node.message ?? "Loading…"}</p>;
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

/** A plugin's rows. A tap opens the row when the list says so (its `action`),
 *  otherwise the row's actions in the native sheet; a long press always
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
            onClick={() => (opens && item.action ? onAction(item.action, { itemId: item.id }) : void sheet(item))}
            {...longPress(() => void sheet(item))}
          >
            {item.imageUrl && /^https:\/\//i.test(item.imageUrl) && <img className="pv-row-art" src={item.imageUrl} alt="" loading="lazy" />}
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
