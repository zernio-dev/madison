"use client";

import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldRow } from "@/components/ui/field-row";
import { FilterDropdown, OptionIcon } from "@/components/ui/filter-dropdown";
import type { FormViewField, FormViewSetValue } from "@/components/ui/form-view-types";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ErrorMark } from "@/components/ui/marks";
import { cn } from "@/libs/design-system";
import { normalizeWebUrlForDisplay } from "@/libs/utils/website-url";

/** 8 lines at least, then as tall as its text, with room left for the head and the foot of the panel. A browser without `field-sizing` keeps the rows. */
const GROWS = "field-sizing-content min-h-44 max-h-[max(--spacing(44),calc(100dvh-(--spacing(80))))]";

interface FieldState<V> {
  id: string;
  values: V;
  error?: string;
  /** Marks the control invalid without a message of its own, for a part of a group whose one message sits under the group. */
  invalid?: boolean;
  /** Raw setter: `name` already ties the value to its key's type. */
  setField: (name: keyof V, value: unknown) => void;
  setValue: FormViewSetValue<V>;
  onBlur: () => void;
  disabled: boolean;
}

const asString = (value: unknown) => (typeof value === "string" ? value : "");
const asStrings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const asNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

function RequiredMark() {
  return <span className="ml-0.5 text-danger look-v2:hidden" aria-hidden>*</span>;
}

// Two looks: today's look stars the required fields in red; the new look marks the optional ones in grey
// instead, so red only ever means an error.
function RequiredOrOptional({ required }: { required?: boolean }) {
  if (required) return <RequiredMark />;
  return <span className="ml-1 hidden font-normal text-muted-foreground look-v2:inline">(optional)</span>;
}

function FieldMessages({ id, help, error }: { id: string; help?: ReactNode; error?: string }) {
  return (
    <>
      {help && <p id={`${id}-help`} className="type-caption">{help}</p>}
      {error && <p id={`${id}-error`} className="text-xs text-foreground look-v2:text-sm"><ErrorMark />{error}</p>}
    </>
  );
}

function describedBy({ id, help, error }: { id: string; help?: ReactNode; error?: string }) {
  const ids = [help && `${id}-help`, error && `${id}-error`].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

function fieldHelp<V>(field: FormViewField<V>, { values, setValue }: Pick<FieldState<V>, "values" | "setValue">): ReactNode {
  return typeof field.help === "function" ? field.help(values, setValue) : field.help;
}

function StackedField<V>({ field, state, aside, children }: {
  field: FormViewField<V>;
  state: FieldState<V>;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 look-v2:gap-1">
      {field.label && (
        <div className="flex items-center justify-between gap-2">
          <Label id={`${state.id}-label`} htmlFor={state.id}>{field.label}<RequiredOrOptional required={field.required || field.markRequired} /></Label>
          {aside}
        </div>
      )}
      {children}
      <FieldMessages id={state.id} help={fieldHelp(field, state)} error={state.error} />
    </div>
  );
}

function ToggleField<V>({ field, state }: { field: Extract<FormViewField<V>, { type: "switch" | "checkbox" }>; state: FieldState<V> }) {
  const checked = state.values[field.name] === true;
  const change = (next: boolean) => {
    state.setField(field.name, next);
    state.onBlur();
  };
  const help = fieldHelp(field, state);
  const aria = { "aria-invalid": state.error ? true : undefined, "aria-describedby": describedBy({ id: state.id, help, error: state.error }) };
  const text = (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Label htmlFor={state.id}>{field.label}{field.required && <RequiredMark />}</Label>
      <FieldMessages id={state.id} help={help} error={state.error} />
    </div>
  );
  if (field.type === "switch") {
    // Under the new look a switch sits left of its label, like a checkbox, instead of across the sheet from it.
    return (
      <div className="flex items-start justify-between gap-4 look-v2:flex-row-reverse look-v2:justify-end look-v2:gap-2">
        {text}
        <Switch id={state.id} checked={checked} onCheckedChange={change} disabled={state.disabled} {...aria} />
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={state.id} checked={checked} onCheckedChange={(next) => change(next === true)} disabled={state.disabled} className="mt-px" {...aria} />
      {text}
    </div>
  );
}

function FieldControl<V>({ field, state }: { field: ControlField<V>; state: FieldState<V> }) {
  const raw = state.values[field.name];
  const common = {
    id: state.id,
    disabled: state.disabled,
    "aria-invalid": state.error || state.invalid ? true : undefined,
    "aria-describedby": describedBy({ id: state.id, help: fieldHelp(field, state), error: state.error }),
  };

  switch (field.type) {
    case "number":
      return (
        <Input
          {...common}
          type="number"
          inputMode="decimal"
          value={asNumber(raw) ?? ""}
          placeholder={field.placeholder}
          min={field.min}
          max={field.max}
          step={field.step}
          onChange={(event) => state.setField(field.name, event.target.value === "" ? null : event.target.valueAsNumber)}
          onBlur={state.onBlur}
        />
      );
    case "select":
      return (
        <Select value={asString(raw) || undefined} onValueChange={(next) => { state.setField(field.name, next); state.onBlur(); }} disabled={state.disabled}>
          <SelectTrigger {...common}>
            <SelectValue placeholder={field.placeholder ?? "Select..."} />
          </SelectTrigger>
          <SelectContent className={field.options.some((option) => option.description) ? "w-(--radix-select-trigger-width) min-w-80" : undefined}>
            {field.options.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.disabled} description={option.description} keywords={option.keywords}>
                <span className="inline-flex items-center gap-2">
                  <OptionIcon opt={option} />
                  {option.label}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "multi-select":
      return (
        <FilterDropdown
          multiple
          label={field.placeholder}
          values={asStrings(raw)}
          onValuesChange={(next) => { state.setField(field.name, next); state.onBlur(); }}
          options={field.options}
          searchable={field.searchable}
          align="start"
          className="w-full justify-between text-sm"
        />
      );
    case "textarea":
      return (
        <Textarea
          {...common}
          value={asString(raw)}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          rows={field.rows ?? 3}
          className={field.grows ? GROWS : undefined}
          dir={field.dir}
          autoFocus={field.autoFocus}
          onChange={(event) => state.setField(field.name, field.normalize ? field.normalize(event.target.value) : event.target.value)}
          onBlur={(event) => { if (field.trim) state.setField(field.name, event.target.value.trim()); state.onBlur(); }}
        />
      );
    default:
      return (
        <Input
          {...common}
          type={field.type}
          inputMode={field.inputMode}
          autoCapitalize={field.inputMode && "none"}
          autoCorrect={field.inputMode && "off"}
          spellCheck={field.inputMode && false}
          value={asString(raw)}
          placeholder={field.placeholder}
          maxLength={field.inputMaxLength ?? field.maxLength}
          dir={field.dir}
          autoFocus={field.autoFocus}
          autoComplete={field.autoComplete}
          onChange={(event) => state.setField(field.name, field.normalize ? field.normalize(event.target.value) : event.target.value)}
          onBlur={(event) => {
            // A web address shows whole once left: "zernio.com" becomes "https://zernio.com", so nobody types the scheme.
            if (field.type === "url") state.setField(field.name, normalizeWebUrlForDisplay(event.target.value));
            else if (field.trim) state.setField(field.name, event.target.value.trim());
            state.onBlur();
          }}
        />
      );
  }
}

/** `190/200` beside a text that comes near its limit, and nothing before that. A short field, such as a time, shows its own limit. */
export function LengthCounter({ length, max, className }: { length: number; max: number; className?: string }) {
  if (max < 40 || length < max * 0.9) return null;
  return <span className={cn("type-caption tabular-nums", className)}>{length}/{max}</span>;
}

/** One declared field with its label, required mark, help and inline error. */
type ControlField<V> = Exclude<FormViewField<V>, { type: "switch" | "checkbox" | "custom" | "fact" }>;

function isControlField<V>(field: FormViewField<V>): field is ControlField<V> {
  return field.type !== "switch" && field.type !== "checkbox" && field.type !== "custom" && field.type !== "fact";
}

export function FormViewFieldItem<V>({ field, state }: { field: FormViewField<V>; state: FieldState<V> }) {
  if (field.type === "fact") return <FieldRow label={field.label} className="py-0 look-v2:py-0">{field.value}</FieldRow>;
  if (field.type === "switch" || field.type === "checkbox") return <ToggleField field={field} state={state} />;
  if (field.type === "custom") {
    const { id, values, setValue, error, disabled } = state;
    const shownInside = !!error && !!field.showsError?.(error, values);
    return <StackedField field={field} state={shownInside ? { ...state, error: undefined } : state}>{field.render({ id, values, setValue, error, disabled })}</StackedField>;
  }
  if (!isControlField(field)) return null;
  const counter = (field.type === "text" || field.type === "textarea") && field.maxLength
    ? <LengthCounter length={asString(state.values[field.name]).length} max={field.maxLength} />
    : undefined;
  return (
    <StackedField field={field} state={state} aside={counter}>
      <FieldControl field={field} state={state} />
    </StackedField>
  );
}

export type { FieldState as FormViewFieldState };
