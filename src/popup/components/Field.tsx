import type { ComponentChildren } from "preact";

/** A labelled form control: small caps label above the control. */
export function Field({
  label,
  children,
}: {
  label: string;
  children: ComponentChildren;
}) {
  return (
    <label class="field">
      <span class="field-label">{label}</span>
      {children}
    </label>
  );
}
