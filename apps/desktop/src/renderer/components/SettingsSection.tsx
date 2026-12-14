import type { ReactNode } from "react";

/**
 * One block of the Settings panel: a hairline, a heading, an optional line of explanation, then the
 * controls. No card around it (DESIGN.md, "No boxes around content"). The look lives in styles.css
 * (`.settings*`), not in Tailwind utilities: the global element rules there (`button { font: inherit }`,
 * `h2`, `input`) sit outside Tailwind's layers and would beat them.
 */
export function SettingsSection({
  id,
  title,
  description,
  children
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section id={id} className="settingsSection">
      <div className="settingsSectionHead">
        <h3>{title}</h3>
        {description ? <p>{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** Equal choices side by side; `columns` wraps them into rows of that many. */
export function SettingsChoices({
  label,
  columns,
  role = "group",
  children
}: {
  label: string;
  columns?: number;
  role?: "group" | "radiogroup";
  children: ReactNode;
}) {
  return (
    <div
      role={role}
      aria-label={label}
      className="settingsChoices"
      style={columns ? { gridAutoFlow: "row", gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
    >
      {children}
    </div>
  );
}
