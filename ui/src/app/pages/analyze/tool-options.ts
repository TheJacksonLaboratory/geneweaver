/**
 * The options each analysis tool offers on /next/analyze, built from `GET /tools/{tool}`.
 *
 * The API serves each tool's form from legacy's `odestatic.tool_param` -- the choices and
 * defaults legacy shows, with legacy's own text as each choice's label -- under the names and
 * types v3 takes, plus the options v3 adds (G3-802). This file turns those fields into form
 * definitions and back into request parameters; it holds no tool's options itself, so a
 * change to the table, or to the API's mapping of it, reaches the page with no change here.
 */

import { parseGeneList } from './visualizations/abba-models';

export type OptionValue = boolean | number | string;
export type OptionValues = Record<string, OptionValue>;

export interface OptionChoice {
  label: string;
  value: OptionValue;
}

/** One entry of `GET /tools/{tool}`'s `parameters`. */
export interface ToolField {
  key: string;
  label: string;
  description?: string | null;
  type: string;
  widget: string;
  default: unknown;
  options?: unknown[];
  choices?: OptionChoice[];
  minimum?: number | null;
  /** The other options' values this one is shown -- and sent -- for; absent for always. */
  shown_when?: Record<string, unknown[]> | null;
  legacy_name?: string | null;
}

interface BaseOption {
  /** The API parameter name. */
  key: string;
  label: string;
  help?: string;
  /** Shown -- and sent -- only for these values of other options. */
  shownWhen?: Record<string, unknown[]>;
}

export interface ChoiceOption extends BaseOption {
  kind: 'select' | 'radio';
  choices: OptionChoice[];
  default: OptionValue;
}

export interface NumberOption extends BaseOption {
  kind: 'number';
  /** Whole numbers only. */
  integer: boolean;
  min?: number;
  default: number;
}

export interface CheckboxOption extends BaseOption {
  kind: 'checkbox';
  default: boolean;
}

/** A list of gene symbols, typed as text and sent as a list (emphasis genes). */
export interface GenesOption extends BaseOption {
  kind: 'genes';
  default: string;
}

export type ToolOptionDefinition = ChoiceOption | NumberOption | CheckboxOption | GenesOption;

/** One API field as a form definition; `undefined` for a widget this page cannot draw. */
function toDefinition(field: ToolField): ToolOptionDefinition | undefined {
  const base: BaseOption = {
    key: field.key,
    label: field.label,
    help: field.description ?? undefined,
    shownWhen: field.shown_when ?? undefined,
  };
  const choices = field.choices ?? [];
  const numeric = field.type === 'integer' || field.type === 'number';
  if (field.widget === 'genes') {
    const genes = Array.isArray(field.default) ? field.default.map(String) : [];
    return { ...base, kind: 'genes', default: genes.join(' ') };
  }
  if (field.widget === 'checkbox') {
    return { ...base, kind: 'checkbox', default: field.default === true };
  }
  if ((field.widget === 'select' || field.widget === 'radio') && choices.length) {
    const known = choices.some((choice) => choice.value === field.default);
    return {
      ...base,
      kind: field.widget,
      choices,
      default: known ? (field.default as OptionValue) : choices[0].value,
    };
  }
  if (numeric) {
    return {
      ...base,
      kind: 'number',
      integer: field.type === 'integer',
      min: field.minimum ?? undefined,
      default: Number(field.default),
    };
  }
  return undefined;
}

/** The API's fields as form definitions, in the API's order. */
export function toOptionDefinitions(fields: ToolField[] | undefined): ToolOptionDefinition[] {
  return (fields ?? [])
    .map(toDefinition)
    .filter((option): option is ToolOptionDefinition => option !== undefined);
}

/** The options at their defaults. */
export function defaultOptionValues(options: ToolOptionDefinition[]): OptionValues {
  return Object.fromEntries(options.map((option) => [option.key, option.default]));
}

/** The options to show -- and send -- for these values. */
export function visibleOptions(
  options: ToolOptionDefinition[],
  values: OptionValues,
): ToolOptionDefinition[] {
  return options.filter(
    (option) =>
      !option.shownWhen ||
      Object.entries(option.shownWhen).every(([key, allowed]) => allowed.includes(values[key])),
  );
}

/** Why the values cannot be sent, or `undefined` if they can. */
export function optionProblem(
  options: ToolOptionDefinition[],
  values: OptionValues,
): string | undefined {
  for (const option of visibleOptions(options, values)) {
    if (option.kind !== 'number') {
      continue;
    }
    const value = values[option.key];
    const atLeast = option.min === undefined ? '' : ` of at least ${option.min}`;
    const wanted = option.integer ? `a whole number${atLeast}` : `a number${atLeast}`;
    if (
      typeof value !== 'number' ||
      Number.isNaN(value) ||
      (option.integer && !Number.isInteger(value)) ||
      (option.min !== undefined && value < option.min)
    ) {
      return `${option.label} must be ${wanted}.`;
    }
  }
  return undefined;
}

/**
 * The request parameters for these values: every option shown, always sent explicitly --
 * the API's form defaults are legacy's, which are not always the endpoint's own when an
 * option is left out (UpSet's Homology). Hidden options are not sent: BooleanAlgebra's
 * "at least N" means nothing outside an intersection. Genes go as a list.
 */
export function optionParameters(
  options: ToolOptionDefinition[],
  values: OptionValues,
): Record<string, unknown> {
  return Object.fromEntries(
    visibleOptions(options, values).map((option) => [
      option.key,
      option.kind === 'genes' ? parseGeneList(String(values[option.key] ?? '')) : values[option.key],
    ]),
  );
}
