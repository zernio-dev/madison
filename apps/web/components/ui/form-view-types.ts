import type { ReactNode } from "react";
import type { LucideIcon } from "@/components/ui/icons";
import type { FilterOption } from "@/components/ui/filter-dropdown";

/** The keys of `V` whose value is a `T`, so a text field can only point at a string key. */
type KeysWhere<V, T> = { [K in keyof V]-?: V[K] extends T ? K : never }[keyof V] & string;

export type FormViewErrors<V> = Partial<Record<keyof V, string>>;

export type FormViewSetValue<V> = <K extends keyof V>(name: K, value: V[K]) => void;

/** Returns the message to show under the field, or nothing when the value is fine. */
type Validate<V, T> = (value: T, values: V) => string | null | undefined;

interface FieldBase<V> {
  label: string;
  /** A function reads the current values, for help that only applies to some of them, and may set them (a one-click fix). */
  help?: ReactNode | ((values: V, setValue: FormViewSetValue<V>) => ReactNode);
  /** Adds the required mark and fails validation while the value is empty (a checkbox: unchecked). */
  required?: boolean;
  /** Marks the field required (never "(optional)") without the generic empty check, for a field whose own `validate` decides when it may be empty. */
  markRequired?: boolean;
  disabled?: boolean;
  /** Skipped by rendering and validation while it returns true. */
  hidden?: (values: V) => boolean;
  /** Opens a heading above this field; the fields after it without a group of their own stay under it. A long form (five or more fields) groups them. */
  group?: string;
  /** Half the width in a wide panel, beside the `half` field next to it. One with no neighbour, and each one on a phone, has the whole width. */
  half?: boolean;
}

export interface FormViewTextField<V> extends FieldBase<V> {
  type: "text" | "email" | "url" | "password" | "textarea";
  name: KeysWhere<V, string>;
  placeholder?: string;
  /** An email typed into a `text` field: the phone's email keyboard, and nothing rewritten while typing. */
  inputMode?: "email";
  /** Caps the input. Near the limit a `n/max` counter shows beside the label. */
  maxLength?: number;
  /** Lets the input take more than `maxLength` (the counter keeps `maxLength`), for values trimmed or cleaned before they count. */
  inputMaxLength?: number;
  rows?: number;
  /** A textarea that gets taller with its text, up to the height of the panel. */
  grows?: boolean;
  autoFocus?: boolean;
  /** The browser autofill hint, e.g. "postal-code". */
  autoComplete?: string;
  /** Trims the value when the field loses focus, e.g. a pasted URL. */
  trim?: boolean;
  /** `auto` for free text that may be Arabic or Hebrew: the input runs right to left when what is typed starts so. */
  dir?: "auto";
  /** Rewrites the value on every keystroke, e.g. stripping spaces from a code. */
  normalize?: (value: string) => string;
  validate?: Validate<V, string>;
  /**
   * Shows `validate`'s error at once, without waiting for a blur, while the value is not one typed here: prefilled, or kept when another
   * field changed (a tax ID after the country). A value being typed still waits for the blur.
   */
  showErrorUntyped?: boolean;
}

export interface FormViewNumberField<V> extends FieldBase<V> {
  type: "number";
  name: KeysWhere<V, number | null>;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  validate?: Validate<V, number | null>;
}

export interface FormViewSelectField<V> extends FieldBase<V> {
  type: "select";
  name: KeysWhere<V, string>;
  options: FilterOption[];
  placeholder?: string;
  validate?: Validate<V, string>;
}

export interface FormViewMultiSelectField<V> extends FieldBase<V> {
  type: "multi-select";
  name: KeysWhere<V, string[]>;
  options: FilterOption[];
  /** The trigger text while nothing is picked. */
  placeholder: string;
  searchable?: boolean;
  validate?: Validate<V, string[]>;
}

export interface FormViewToggleField<V> extends FieldBase<V> {
  /** A switch sits right of its label and help; a checkbox sits left of them. */
  type: "switch" | "checkbox";
  name: KeysWhere<V, boolean>;
  validate?: Validate<V, boolean>;
}

export interface FormViewCustomField<V> extends Partial<Omit<FieldBase<V>, "hidden">> {
  type: "custom";
  /** Ties the field's error and `required` check to one value. */
  name?: keyof V & string;
  hidden?: (values: V) => boolean;
  render: (field: { id: string; values: V; setValue: FormViewSetValue<V>; error?: string; disabled: boolean }) => ReactNode;
  validate?: (values: V) => string | null | undefined;
  /** True when `render` shows this error itself, next to the part it names (an address's street): it is not repeated under the field. */
  showsError?: (error: string, values: V) => boolean;
}

/** A read-only value beside its label, in the facts style of a detail drawer: context for the form, never a control. */
export interface FormViewFactField<V> {
  type: "fact";
  label: string;
  value: ReactNode;
  name?: never;
  required?: never;
  markRequired?: never;
  help?: never;
  disabled?: never;
  validate?: never;
  hidden?: (values: V) => boolean;
  group?: string;
  half?: boolean;
}

export type FormViewField<V> =
  | FormViewTextField<V>
  | FormViewNumberField<V>
  | FormViewSelectField<V>
  | FormViewMultiSelectField<V>
  | FormViewToggleField<V>
  | FormViewCustomField<V>
  | FormViewFactField<V>;

/** Resolve `{ fieldErrors }` to keep the form open with errors under those fields (a server-side check), `{ toast }` to replace the success toast. Reject to show the error's message above the buttons. */
export type FormViewSubmitResult<V> = void | { fieldErrors: FormViewErrors<V> } | { toast: string };

export interface FormViewProps<V extends object> {
  /** `page`: rendered in place on a page of its own (a hosted form), always open, with no Cancel. */
  as?: "sheet" | "dialog" | "page";
  size?: "sm" | "md" | "lg" | "xl";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  /** A sheet's own picture above the title (a platform tile), in place of `icon`. */
  picture?: ReactNode;

  /** Read each time the form opens: an empty draft to create, the row's values to edit. */
  initialValues: V;
  /** `false`, `null` and `undefined` entries are skipped, so a page can write `isNew && { ... }`. */
  fields: Array<FormViewField<V> | false | null | undefined>;
  /** Cross-field checks, merged over the per-field ones. */
  validate?: (values: V) => FormViewErrors<V>;
  /** Server errors the form opens with, e.g. the field a review refused last time; each clears once its field changes. */
  initialErrors?: FormViewErrors<V>;
  /** The opening errors only mark their fields (red, no line under them): the intro already says why. */
  initialErrorsMarkOnly?: boolean;
  /** Above the fields, e.g. a plan-limit Callout. */
  intro?: ReactNode;

  onSubmit: (values: V) => Promise<FormViewSubmitResult<V>>;
  /** A function reads the current values, e.g. "Enroll 3 contacts". */
  submitLabel?: string | ((values: V) => string);
  /** The button's text while the submit runs ("Applying…"), beside its spinner; the submit label when absent. */
  submittingLabel?: string;
  cancelLabel?: string;
  submitDisabled?: boolean | ((values: V) => boolean);
  /** Disables submit while it returns a reason, and shows the reason on the button, e.g. "Add a name first." */
  submitDisabledReason?: (values: V) => string | null;
  /** One line directly above the buttons, e.g. what pressing submit agrees to. */
  submitNote?: ReactNode;
  /** Nothing to submit for now (the form only shows where things stand): no submit button, and cancel reads "Close". */
  readOnly?: boolean;
  /** With `readOnly`: a main button that does something else than save, in the place of submit, e.g. the step that fills in the form. */
  primaryAction?: (form: { values: V; setValue: FormViewSetValue<V> }) => ReactNode;
  /** Keeps submit disabled until a value differs from `initialValues`, for edit forms. */
  requireChanges?: boolean;
  successToast?: string;
  /** Asks before closing with unsaved edits. Defaults to false. */
  confirmDiscard?: boolean;
  /** Every change to the values while open, the opening values included: a form that keeps a draft saves it from here. */
  onValuesChange?: (values: V) => void;
  /**
   * Submit (or a step's Continue) was stopped by the form's own checks: each invalid field's key, its message, and whether it was a
   * required field left empty. For analytics: the message can quote what was typed, so send a key derived from it, never the message.
   */
  onInvalidSubmit?: (invalid: Array<{ field: string; message: string; required: boolean }>) => void;
  /**
   * A form in steps, one topic each (the phone-number KYC pattern): "Step 2 of 4 · About you" over a progress bar, and from the second
   * step the cancel button is Back. The page shows each step's fields (their `hidden`) and moves on in `onSubmit`, answering
   * `{ fieldErrors: {} }` to stay open; required fields are checked per step, since hidden ones are skipped.
   */
  steps?: { current: number; titles: string[]; onBack: () => void };
}
