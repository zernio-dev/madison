"use client";

import { Fragment, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ChevronLeft } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { useDismissLock } from "@/components/ui/dismiss-lock";
import { DrawerCoveredContext } from "@/components/ui/drawer-step-host";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormViewFieldItem } from "@/components/ui/form-view-fields";
import type { FormViewErrors, FormViewField, FormViewProps, FormViewSetValue } from "@/components/ui/form-view-types";
import { DrawerBody, DrawerFooter, DrawerShell } from "@/components/ui/drawer-shell";
import { cn } from "@/libs/design-system";
import { cleanErrors, fieldKey, missingRequiredKeys, normalizeUrlFields, validateFormView, visibleFields } from "@/components/ui/validate-form-view";

function useFormState<V extends object>({ open, initialValues, initialErrors }: { open: boolean; initialValues: V; initialErrors?: FormViewErrors<V> }) {
  const [values, setValues] = useState(initialValues);
  const [baseline, setBaseline] = useState(() => JSON.stringify(initialValues));
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  // Fields whose value was typed (or picked) in the field itself since the form opened; a value set from elsewhere was not.
  const [typed, setTyped] = useState<Set<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [triedDisabledSubmit, setTriedDisabledSubmit] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>(() => cleanErrors(initialErrors ?? {}));
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setValues(initialValues);
      setBaseline(JSON.stringify(initialValues));
      setTouched(new Set());
      setTyped(new Set());
      setSubmitted(false);
      setTriedDisabledSubmit(false);
      setServerErrors(cleanErrors(initialErrors ?? {}));
      setSubmitError(null);
    }
  }

  const setField = (name: keyof V, value: unknown) => {
    setValues((current) => ({ ...current, [name]: value }));
    setServerErrors(({ [String(name)]: _cleared, ...rest }) => rest);
    setSubmitError(null);
  };
  const setValue: FormViewSetValue<V> = (name, value) => setField(name, value);
  const touch = (key: string) => setTouched((current) => (current.has(key) ? current : new Set(current).add(key)));
  const markTyped = (key: string) => setTyped((current) => (current.has(key) ? current : new Set(current).add(key)));
  const dirty = JSON.stringify(values) !== baseline;

  return { values, setValues, setField, setValue, touched, touch, typed, markTyped, submitted, setSubmitted, triedDisabledSubmit, setTriedDisabledSubmit, serverErrors, setServerErrors, submitError, setSubmitError, dirty };
}

function resolve<V, T>(prop: T | ((values: V) => T), values: V): T {
  return typeof prop === "function" ? (prop as (values: V) => T)(values) : prop;
}

const opensItsGroup = <V,>(fields: FormViewField<V>[], index: number) => !!fields[index]?.group && fields[index].group !== fields[index - 1]?.group;

/** The fields that stand two in a row: `half` ones, in pairs from the top. One with no neighbour has the whole row. Null for a form that has none. */
function inRows<V>(fields: FormViewField<V>[]): Set<number> | null {
  if (!fields.some(({ half }) => half)) return null;
  const pairs = new Set<number>();
  fields.forEach(({ half }, index) => {
    if (half && fields[index - 1]?.half && !pairs.has(index - 1) && !opensItsGroup(fields, index)) pairs.add(index - 1).add(index);
  });
  return pairs;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Something went wrong. Please try again.";
}

function FormSurface({ as, size, open, onClose, confirmClose, header, children }: {
  as: "sheet" | "dialog" | "page";
  size: "sm" | "md" | "lg" | "xl";
  open: boolean;
  onClose: () => void;
  confirmClose: () => boolean | Promise<boolean>;
  header: Pick<FormViewProps<object>, "title" | "description" | "icon" | "picture">;
  children: ReactNode;
}) {
  const Icon = header.icon;
  const onOpenChange = (next: boolean) => { if (!next) onClose(); };
  // A page of its own (a hosted form behind a share link): the same header and body in a card, nothing to close.
  if (as === "page") {
    return (
      <section className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4 shadow-xs sm:p-6">
        <header className="flex items-start gap-3">
          {header.picture ?? (Icon && <Icon className="size-5 text-muted-foreground" />)}
          <div className="min-w-0 space-y-1">
            <h1 className="type-section-title look-v2:type-heading-16">{header.title}</h1>
            {header.description && <p className="type-caption">{header.description}</p>}
          </div>
        </header>
        {children}
      </section>
    );
  }
  if (as === "dialog") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size={size}>
          <DialogHeader className="pr-6">
            <DialogTitle className="flex items-center gap-2">{Icon && <Icon className="size-4 text-muted-foreground" />}{header.title}</DialogTitle>
            {header.description && <DialogDescription>{header.description}</DialogDescription>}
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <DrawerShell open={open} onOpenChange={onOpenChange} confirmClose={confirmClose} size={size} icon={Icon} picture={header.picture} title={header.title} description={header.description}>
      {children}
    </DrawerShell>
  );
}

/**
 * While the form saves, the X and Back of its panel are off, as its own buttons are. Not under a step that the save itself opened, such as
 * the choice of a model: the person must be able to leave that one.
 */
function SavingLock({ saving }: { saving: boolean }) {
  const covered = useContext(DrawerCoveredContext);
  useDismissLock(saving && !covered);
  return null;
}

/** The primary submit while it is busy with a `submittingLabel` keeps its normal look: still not clickable, but the words it waits with stay readable, not greyed out. */
const SUBMITTING_READABLE = "disabled:opacity-100 disabled:cursor-wait look-v2:disabled:bg-primary look-v2:disabled:text-primary-foreground";

/**
 * THE dashboard create/edit form: a page declares its fields and a submit that returns a promise,
 * and the recipe owns the sheet or dialog, labels, required marks, validation, inline errors,
 * the submit spinner, the failure callout, the success toast and the discard-changes confirm.
 */
export function FormView<V extends object>(props: FormViewProps<V>) {
  const { as = "sheet", size = "md", open, onOpenChange, initialValues, onSubmit, confirmDiscard = false } = props;
  const baseId = useId();
  const confirm = useConfirm();
  const [submitting, setSubmitting] = useState(false);
  // The state disables the button only from the next render: a double click or a repeated Enter lands before it, so the ref decides.
  const submitInFlight = useRef(false);
  // Counts the times that this form was open: the late answer of a save never closes, or marks, a form that was opened after it.
  const opening = useRef(0);
  useEffect(() => {
    if (!open) return;
    return () => { opening.current += 1; };
  }, [open]);
  const form = useFormState({ open, initialValues, initialErrors: props.initialErrors });

  const onValuesChange = useRef(props.onValuesChange);
  useEffect(() => { onValuesChange.current = props.onValuesChange; });
  useEffect(() => { if (open) onValuesChange.current?.(form.values); }, [open, form.values]);

  const fields = visibleFields(props.fields, form.values);
  const clientErrors = validateFormView({ fields, values: form.values, validate: props.validate });
  const fieldId = (key: string) => `${baseId}-${key}`;
  const missing = missingRequiredKeys(fields, form.values);
  // An empty required field is only an error once the person tries to submit: leaving it (or a menu taking the focus back) is not a mistake.
  const shownOnBlur = (key: string) => form.touched.has(key) && !missing.has(key);
  // `showErrorUntyped`: a value the person did not type there (prefilled, or kept when another field changed) is judged at once.
  const untypedShown = new Set(fields.flatMap((field, index) => ("showErrorUntyped" in field && field.showErrorUntyped ? [fieldKey(field, index)] : [])));
  const shownUntyped = (key: string) => untypedShown.has(key) && !form.typed.has(key) && !missing.has(key);
  const shownError = (key: string) => form.serverErrors[key] ?? (form.submitted || shownOnBlur(key) || shownUntyped(key) ? clientErrors[key] : undefined);
  // Still the error the form opened with, which only marks its field.
  const markedOnly = (key: string) => !!props.initialErrorsMarkOnly && form.serverErrors[key] !== undefined && form.serverErrors[key] === (props.initialErrors as Record<string, unknown> | undefined)?.[key];

  const steps = props.steps;
  const stepIndex = steps?.current ?? 0;
  // A new step starts clean, from its first render: its empty required fields are not errors until Continue is pressed on it.
  const [seenStep, setSeenStep] = useState(stepIndex);
  if (stepIndex !== seenStep) {
    setSeenStep(stepIndex);
    form.setSubmitted(false);
  }
  // And from its top, with the focus on its label (Back unmounts the button that had it).
  const body = useRef<HTMLDivElement>(null);
  const stepLabel = useRef<HTMLParagraphElement>(null);
  const firstStepRender = useRef(true);
  useEffect(() => {
    if (firstStepRender.current) { firstStepRender.current = false; return; }
    body.current?.scrollTo({ top: 0 });
    stepLabel.current?.focus();
  }, [stepIndex]);

  // Once discarding is agreed, the close that follows does not ask again (a step's drawer closing calls back into requestClose).
  const discardAgreed = useRef(false);
  useEffect(() => { if (open) discardAgreed.current = false; }, [open]);
  const asksBeforeClosing = () => confirmDiscard && form.dirty && !discardAgreed.current;
  const agreesToClose = async () => {
    if (!asksBeforeClosing()) return true;
    const discard = await confirm({ title: "Discard changes?", description: "Your edits to this form will be lost.", confirmLabel: "Discard", cancelLabel: "Keep editing" });
    if (discard) discardAgreed.current = true;
    return discard;
  };
  const requestClose = async () => {
    if (submitting) return;
    // Nothing to lose closes in the same tick, as before.
    if (asksBeforeClosing() && !(await agreesToClose())) return;
    onOpenChange(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // React bubbles submit through portals: a sheet opened from inside another form (the Answer sheet in the application drawer) would
    // also submit that form.
    event.stopPropagation();
    if (submitInFlight.current) return;
    form.setSubmitted(true);
    // Enter submits without a blur: the web addresses are made whole here too, and checked as sent.
    const values = normalizeUrlFields(fields, form.values);
    if (values !== form.values) form.setValues(values);
    const errors = values === form.values ? clientErrors : validateFormView({ fields, values, validate: props.validate });
    const firstInvalid = Object.keys(errors)[0];
    if (firstInvalid) {
      document.getElementById(fieldId(firstInvalid))?.focus();
      if (props.onInvalidSubmit) {
        const missingNow = values === form.values ? missing : missingRequiredKeys(fields, values);
        props.onInvalidSubmit(Object.entries(errors).map(([field, message]) => ({ field, message, required: missingNow.has(field) })));
      }
      return;
    }
    submitInFlight.current = true;
    setSubmitting(true);
    const savedIn = opening.current;
    const isGone = () => opening.current !== savedIn;
    try {
      const result = await onSubmit(values);
      if (result && "fieldErrors" in result) {
        if (!isGone()) form.setServerErrors(cleanErrors(result.fieldErrors));
        return;
      }
      const message = result && "toast" in result ? result.toast : props.successToast;
      if (message) toast.success(message);
      if (!isGone()) onOpenChange(false);
    } catch (error) {
      if (!isGone()) form.setSubmitError(errorMessage(error));
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  };

  const disabledReason = submitting ? null : (props.submitDisabledReason?.(form.values) ?? null);
  // Touch screens never show the tooltip, so once the person has engaged with the form the reason is also written beside the button.
  const engaged = form.triedDisabledSubmit || form.dirty || form.touched.size > 0;
  const disabledCaption = disabledReason && engaged && <p className="self-center type-caption">{disabledReason}</p>;
  const submitButton = (
    <span className="contents" onPointerDown={() => { if (disabledReason) form.setTriedDisabledSubmit(true); }}>
      <DisabledReason reason={disabledReason}>
        <Button type="submit" loading={submitting} className={submitting && props.submittingLabel ? SUBMITTING_READABLE : undefined} disabled={!!disabledReason || resolve(props.submitDisabled, form.values) || (props.requireChanges && !form.dirty)}>{(submitting && props.submittingLabel) || (resolve(props.submitLabel, form.values) ?? "Save")}</Button>
      </DisabledReason>
    </span>
  );
  const mainButton = props.readOnly ? props.primaryAction?.({ values: form.values, setValue: form.setValue }) : submitButton;
  const cancelButton = steps && stepIndex > 0 ? (
    <Button type="button" variant="outline" onClick={steps.onBack} disabled={submitting}><ChevronLeft /> Back</Button>
  ) : (
    // A page has nothing to close back to.
    as === "page" ? null : <Button type="button" variant="outline" onClick={() => void requestClose()} disabled={submitting}>{props.cancelLabel ?? (props.readOnly ? "Close" : "Cancel")}</Button>
  );
  // The phone-number KYC drawer's progress: where you are, then the bar.
  const progress = steps && (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between type-caption">
        <p ref={stepLabel} tabIndex={-1} aria-live="polite" className="outline-none">Step {stepIndex + 1} of {steps.titles.length}<span className="text-muted-foreground"> · </span><span className="font-medium text-foreground">{steps.titles[stepIndex]}</span></p>
        <span aria-hidden>{Math.round(((stepIndex + 1) / steps.titles.length) * 100)}%</span>
      </div>
      <div
        role="progressbar" aria-valuemin={1} aria-valuemax={steps.titles.length} aria-valuenow={stepIndex + 1}
        aria-valuetext={`Step ${stepIndex + 1} of ${steps.titles.length}, ${steps.titles[stepIndex]}`}
        className="h-1 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-foreground transition-all duration-300" style={{ width: `${((stepIndex + 1) / steps.titles.length) * 100}%` }} />
      </div>
    </div>
  );

  const wide = inRows(fields);
  const drawnFields = fields.map((field, index) => {
    const key = fieldKey(field, index);
    const opensGroup = opensItsGroup(fields, index);
    const item = (
      <FormViewFieldItem
        field={field}
        state={{
          id: fieldId(key),
          values: form.values,
          error: markedOnly(key) ? undefined : shownError(key),
          invalid: markedOnly(key) || undefined,
          setField: (name, value) => { if (name === field.name) form.markTyped(key); form.setField(name, value); },
          setValue: form.setValue,
          onBlur: () => form.touch(key),
          disabled: submitting || !!field.disabled,
        }}
      />
    );
    return (
      <Fragment key={key}>
        {opensGroup && <p className={cn("type-eyebrow", index > 0 && "pt-1", wide && "sm:col-span-2")}>{field.group}</p>}
        {wide ? <div className={cn("min-w-0", wide.has(index) || "sm:col-span-2")}>{item}</div> : item}
      </Fragment>
    );
  });

  const fieldList = (
    <>
      {progress}
      {props.intro}
      {wide ? <div className="grid min-w-0 gap-3 sm:grid-cols-2">{drawnFields}</div> : drawnFields}
    </>
  );

  return (
    <FormSurface as={as} size={size} open={open} onClose={() => void requestClose()} confirmClose={() => (asksBeforeClosing() ? agreesToClose() : true)} header={{ title: props.title, description: props.description, icon: props.icon, picture: props.picture }}>
      <SavingLock saving={submitting} />
      <form onSubmit={submit} noValidate className={as === "sheet" ? "flex min-h-0 min-w-0 flex-1 flex-col" : "flex min-w-0 flex-col gap-4 look-v2:gap-3"}>
        {as === "sheet" ? (
          <DrawerBody ref={body} layout="flex" className="gap-3">
            {fieldList}
          </DrawerBody>
        ) : (
          <div ref={body} className="flex min-w-0 flex-col gap-3">
            {fieldList}
          </div>
        )}
        {form.submitError && <Callout tone="danger" className={as === "sheet" ? "mx-(--sheet-gutter) mb-(--sheet-padding)" : undefined}>{form.submitError}</Callout>}
        {as === "sheet" ? (
          <>
            {props.submitNote && <p className="px-(--sheet-gutter) py-2 type-caption">{props.submitNote}</p>}
            <DrawerFooter>{disabledCaption}{cancelButton}{mainButton}</DrawerFooter>
          </>
        ) : (
          <>
            {props.submitNote && <p className="type-caption">{props.submitNote}</p>}
            {as === "page"
              ? <div className="flex flex-col-reverse gap-2 border-t border-border pt-3 sm:flex-row sm:justify-end">{disabledCaption}{cancelButton}{mainButton}</div>
              : <DialogFooter className="gap-2 sm:space-x-0 look-v2:-mx-3 look-v2:-mb-3 look-v2:border-t look-v2:border-border look-v2:px-3 look-v2:py-2">{disabledCaption}{cancelButton}{mainButton}</DialogFooter>}
          </>
        )}
      </form>
    </FormSurface>
  );
}
