'use client';

import { Button } from '@/components/ui/button';
import { Plus, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SelectField } from '@/components/ui/select';
import { MAX_FILTERS, type RuleFilter, type RuleOptions } from '@madison/core/madison/user-rules/contract';
import { type FilterValues, newFilter } from './rule-form';
import { FILTER_OPS, filterFieldLabel } from './rule-words';

/** A saved filter can hold a field or an operator that the catalogue does not offer here: it stays until someone picks another. */
const withCurrent = (offered: readonly string[], current: string) => (offered.includes(current) ? [...offered] : [current, ...offered]);

/** Zernio's text filters, one per row: which objects the rule looks at. None is every object of the level. */
export function FiltersField({
  value,
  onChange,
  options,
  level,
  disabled,
}: {
  value: FilterValues[];
  onChange: (filters: FilterValues[]) => void;
  options: RuleOptions | undefined;
  level: string;
  disabled: boolean;
}) {
  const fields = options?.levels.find((one) => one.level === level)?.filterFields ?? [];
  const ops = options?.filterOps ?? [];
  const change = (index: number, edit: Partial<FilterValues>) =>
    onChange(value.map((filter, at) => (at === index ? { ...filter, ...edit } : filter)));
  return (
    <div className="space-y-3">
      {value.map((filter, index) => {
        const name = `Filter ${index + 1}`;
        return (
          <div key={index} role="group" aria-label={name} className="flex items-center gap-2">
            <SelectField
              aria-label={`${name}: field`}
              className="min-w-0 flex-1"
              value={filter.field}
              disabled={disabled}
              onValueChange={(field) => change(index, { field: field as RuleFilter['field'] })}
              options={withCurrent(fields, filter.field).map((field) => ({ value: field, label: filterFieldLabel(field) }))}
            />
            <SelectField
              aria-label={`${name}: comparison`}
              className="min-w-0 flex-1"
              value={filter.op}
              disabled={disabled}
              onValueChange={(op) => change(index, { op: op as RuleFilter['op'] })}
              options={withCurrent(ops, filter.op).map((op) => ({ value: op, label: FILTER_OPS[op as RuleFilter['op']] ?? op }))}
            />
            <Input
              aria-label={`${name}: text`}
              className="min-w-0 flex-1"
              placeholder="Text"
              maxLength={200}
              disabled={disabled}
              value={filter.value}
              onChange={(event) => change(index, { value: event.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove ${name.toLowerCase()}`}
              disabled={disabled}
              onClick={() => onChange(value.filter((_, at) => at !== index))}
            >
              <X className="size-4" aria-hidden />
            </Button>
          </div>
        );
      })}
      {value.length < MAX_FILTERS && fields.length > 0 && ops.length > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onChange([...value, newFilter(options, level)])}
        >
          <Plus className="size-3.5" aria-hidden /> Add a filter
        </Button>
      ) : null}
    </div>
  );
}
