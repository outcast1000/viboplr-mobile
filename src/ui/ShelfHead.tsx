import type { ReactNode } from "react";

/** A Home shelf's heading: its title, a one-line subtitle, and an optional
 *  link on the right (Live radio's "All stations"). Every shelf uses it, so
 *  they all read the same. */
export function ShelfHead({ title, subtitle, action, id }: { title: string; subtitle?: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <>
      <div className="section-head" id={id}>
        <h2 className="section-title">{title}</h2>
        {action}
      </div>
      {subtitle && <p className="hint shelf-sub">{subtitle}</p>}
    </>
  );
}
