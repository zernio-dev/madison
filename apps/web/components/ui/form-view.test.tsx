// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { FormView } from "@/components/ui/form-view";
import type { FormViewField } from "@/components/ui/form-view-types";

type Values = Record<"a" | "b" | "c" | "d" | "e", string>;
const VALUES: Values = { a: "", b: "", c: "", d: "", e: "" };
const field = (name: keyof Values, more: object = {}): FormViewField<Values> => ({ type: "text", name, label: name.toUpperCase(), ...more });

function show(fields: FormViewField<Values>[]) {
  render(
    <ConfirmProvider>
      <FormView<Values> as="sheet" size="lg" open onOpenChange={vi.fn()} title="Form" fields={fields} initialValues={VALUES} onSubmit={vi.fn()} submitLabel="Save" />
    </ConfirmProvider>,
  );
}
/** The input of a field. Its label also holds a hidden "(optional)". */
const input = (label: string) => screen.getByLabelText(new RegExp(`^${label}\\b`));
/** Whether the field has the whole row of a form that puts fields two in a row. */
const whole = (label: string) => input(label).closest(".min-w-0.sm\\:col-span-2") !== null;

describe("the rows of a form", () => {
  it("puts two half fields that stand together in one row, and gives each other field the whole row", () => {
    show([field("a"), field("b", { half: true }), field("c", { half: true }), field("d", { half: true }), field("e")]);
    expect(["A", "B", "C", "D", "E"].map(whole)).toEqual([true, false, false, true, true]);
  });

  it("starts a new row where a group opens, and does not count a hidden field", () => {
    show([field("a", { half: true }), field("b", { half: true, group: "More" }), field("c", { half: true, hidden: () => true }), field("d", { half: true })]);
    expect(["A", "B", "D"].map(whole)).toEqual([true, false, false]);
  });

  it("leaves a form with no half field as it was", () => {
    show([field("a"), field("b")]);
    expect(input("A").closest(".grid")).toBeNull();
  });
});
