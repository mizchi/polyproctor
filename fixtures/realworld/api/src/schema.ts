/**
 * A validator for the subset of JSON Schema the contracts use (contracts/README.md): `type`,
 * `required`, `properties`, `items`, `enum`, `pattern`, `minimum`, `minItems` and `format:
 * date-time`, plus the annotations `$id`, `$schema`, `title` and `description`.
 *
 * A schema is compiled once into a function. A keyword outside the subset is an error at compile
 * time rather than being silently ignored, so a contract change cannot weaken validation unnoticed.
 */
import type { Issue } from './errors.ts';

export type SchemaType = 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean' | 'null';

export interface JsonSchema {
  $id?: string;
  $schema?: string;
  title?: string;
  description?: string;
  type?: SchemaType | readonly SchemaType[];
  required?: readonly string[];
  properties?: Readonly<Record<string, JsonSchema>>;
  items?: JsonSchema;
  enum?: readonly unknown[];
  pattern?: string;
  minimum?: number;
  minItems?: number;
  format?: 'date-time';
}

/** Returns every problem found in `value`; an empty list means it is valid. */
export type Validate = (value: unknown) => Issue[];

/** The schema itself uses something this validator does not implement. */
export class UnsupportedSchemaError extends Error {}

const KEYWORDS = new Set([
  '$id', '$schema', 'title', 'description', 'type', 'required', 'properties', 'items', 'enum',
  'pattern', 'minimum', 'minItems', 'format',
]);
const TYPES = new Set<string>(['object', 'array', 'string', 'integer', 'number', 'boolean', 'null']);

type Check = (value: unknown, path: string, issues: Issue[]) => void;

export function compileSchema(schema: JsonSchema): Validate {
  const check = compile(schema, '#');
  return (value) => {
    const issues: Issue[] = [];
    check(value, '', issues);
    return issues;
  };
}

function compile(schema: JsonSchema, at: string): Check {
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key)) throw new UnsupportedSchemaError(`${at}: unsupported keyword "${key}"`);
  }
  const checks: Check[] = [];

  if (schema.type !== undefined) {
    const types: readonly string[] = typeof schema.type === 'string' ? [schema.type] : schema.type;
    for (const t of types) if (!TYPES.has(t)) throw new UnsupportedSchemaError(`${at}: unknown type "${t}"`);
    checks.push((v, path, issues) => {
      if (!types.some((t) => hasType(v, t))) issues.push({ path, message: `must be ${types.join(' or ')}` });
    });
  }
  if (schema.enum !== undefined) {
    const allowed = schema.enum;
    checks.push((v, path, issues) => {
      if (!allowed.includes(v)) issues.push({ path, message: `must be one of ${allowed.map((a) => JSON.stringify(a)).join(', ')}` });
    });
  }
  if (schema.pattern !== undefined) {
    const re = new RegExp(schema.pattern, 'u');
    checks.push((v, path, issues) => {
      if (typeof v === 'string' && !re.test(v)) issues.push({ path, message: `must match ${schema.pattern}` });
    });
  }
  if (schema.format !== undefined) {
    if (schema.format !== 'date-time') throw new UnsupportedSchemaError(`${at}: unsupported format "${schema.format}"`);
    checks.push((v, path, issues) => {
      if (typeof v === 'string' && !isDateTime(v)) issues.push({ path, message: 'must be an RFC 3339 date-time' });
    });
  }
  if (schema.minimum !== undefined) {
    const min = schema.minimum;
    checks.push((v, path, issues) => {
      if (typeof v === 'number' && v < min) issues.push({ path, message: `must be >= ${min}` });
    });
  }
  if (schema.minItems !== undefined) {
    const min = schema.minItems;
    checks.push((v, path, issues) => {
      if (Array.isArray(v) && v.length < min) issues.push({ path, message: `must have at least ${min} item(s)` });
    });
  }
  if (schema.required !== undefined) {
    const required = schema.required;
    checks.push((v, path, issues) => {
      if (!isObject(v)) return;
      for (const key of required) {
        if (!Object.hasOwn(v, key)) issues.push({ path: `${path}/${escape(key)}`, message: 'is required' });
      }
    });
  }
  if (schema.properties !== undefined) {
    const props = Object.entries(schema.properties).map(([key, sub]) => [key, compile(sub, `${at}/properties/${key}`)] as const);
    checks.push((v, path, issues) => {
      if (!isObject(v)) return;
      for (const [key, sub] of props) {
        if (Object.hasOwn(v, key)) sub(v[key], `${path}/${escape(key)}`, issues);
      }
    });
  }
  if (schema.items !== undefined) {
    const item = compile(schema.items, `${at}/items`);
    checks.push((v, path, issues) => {
      if (Array.isArray(v)) v.forEach((x, i) => item(x, `${path}/${i}`, issues));
    });
  }

  return (v, path, issues) => {
    for (const c of checks) c(v, path, issues);
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasType(v: unknown, type: string): boolean {
  switch (type) {
    case 'object': return isObject(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'integer': return Number.isInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'boolean': return typeof v === 'boolean';
    default: return v === null;
  }
}

/** JSON pointer escaping of one reference token. */
function escape(key: string): string {
  return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/;

/** RFC 3339 `date-time`, with real calendar dates (no Feb 30) and a leap second allowed. */
export function isDateTime(s: string): boolean {
  const m = DATE_TIME.exec(s);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offsetOk = m[9] === undefined || (Number(m[9]) < 24 && Number(m[10]) < 60);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth && hour < 24 && minute < 60 && second <= 60 && offsetOk;
}
