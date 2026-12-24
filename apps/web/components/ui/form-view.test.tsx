// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { DrawerShell } from "@/components/ui/drawer-shell";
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

describe("a form whose save has no answer yet", () => {
  let answer: () => void;
  let refuse: (error: Error) => void;
  const save = () => new Promise<void>((resolve, reject) => { answer = resolve; refuse = reject; });
  const x = () => screen.getByRole<HTMLButtonElement>("button", { name: "Close" });
  const formOf = (title: string, close: () => void) => (
    <FormView<Values> key={title} open onOpenChange={close} title={title} fields={[field("a")]} initialValues={VALUES} onSubmit={save} submitLabel="Save" />
  );
  afterEach(cleanup);

  it("switches the X off until the save ends, also when it ends with an error, and keeps what the person typed", async () => {
    const close = vi.fn();
    render(<ConfirmProvider>{formOf("Form", close)}</ConfirmProvider>);
    fireEvent.change(input("A"), { target: { value: "My words" } });
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(x().disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(async () => refuse(new Error("Madison did not answer in time.")));
    expect(screen.getByText("Madison did not answer in time.")).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    expect((input("A") as HTMLInputElement).value).toBe("My words");
    expect(x().disabled).toBe(false);
    fireEvent.click(x());
    expect(close).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("leaves the X on for a step that opened over it during the save: that one can be left", async () => {
    let ask: () => void = () => {};
    const left = vi.fn();
    const Page = () => {
      const [asks, setAsks] = useState(false);
      ask = () => setAsks(true);
      const leave = () => { left(); setAsks(false); };
      return (
        <ConfirmProvider>
          {formOf("Form", vi.fn())}
          <DrawerShell open={asks} onOpenChange={leave} confirmClose={() => { leave(); return false; }} title="Choose">Choose one</DrawerShell>
        </ConfirmProvider>
      );
    };
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await act(async () => ask());
    expect(x().disabled).toBe(false);
    await act(async () => fireEvent.click(x()));
    expect(left).toHaveBeenCalledOnce();
    // The form is back, and still saves.
    expect(x().disabled).toBe(true);
    await act(async () => answer());
  });

  it("stays open, as a step of a panel, when the person presses the X of that panel", async () => {
    const closed = vi.fn();
    const Page = () => {
      const [panel, setPanel] = useState(true);
      const [form, setForm] = useState(true);
      return (
        <ConfirmProvider>
          <DrawerShell open={panel} onOpenChange={(open) => { closed(); setPanel(open); }} title="Panel">
            {form ? formOf("Form", () => setForm(false)) : <p>Back in the panel</p>}
          </DrawerShell>
        </ConfirmProvider>
      );
    };
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(x().disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(true);
    await act(async () => fireEvent.click(x()));
    expect(closed).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Form" })).toBeTruthy();
    await act(async () => answer());
    expect(screen.getByText("Back in the panel")).toBeTruthy();
    // The save is over: the X closes the panel again.
    await act(async () => fireEvent.click(x()));
    expect(closed).toHaveBeenCalledOnce();
  });

  it("closes no other form that was opened after it, when its answer comes late", async () => {
    let show: (title: string | null) => void = () => {};
    const Page = () => {
      const [title, setTitle] = useState<string | null>("First");
      show = setTitle;
      return <ConfirmProvider>{title ? formOf(title, () => setTitle(null)) : <p>No form</p>}</ConfirmProvider>;
    };
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    const late = answer;
    act(() => show("Second"));
    await act(async () => late());
    expect(screen.getByRole("dialog", { name: "Second" })).toBeTruthy();
    // The second one still closes by its own save.
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => answer());
    expect(screen.getByText("No form")).toBeTruthy();
  });
});
