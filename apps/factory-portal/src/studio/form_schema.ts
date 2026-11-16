/**
 * Generates the studio's editing forms from the block zod schemas
 * (docs/SWARM_CONTRACTS.md section 9, `BlockFormSchema`).
 *
 * The walker reads zod v3 internals structurally (`_def.typeName`) so this app
 * needs no zod dependency of its own. Supported nodes: ZodObject, ZodArray,
 * ZodEnum, ZodNativeEnum, ZodLiteral, ZodUnion/ZodDiscriminatedUnion, ZodString,
 * ZodNumber, ZodBoolean, wrapped by ZodDefault / ZodOptional / ZodNullable /
 * ZodEffects / ZodBranded / ZodReadonly / ZodCatch / ZodPipeline. Anything else
 * (records, maps, tuples, lazies) is left out of the form; the value survives
 * untouched in the draft because the UI edits a copy of the whole block.
 *
 * Paths are dotted and relative to the block (`props.heading`,
 * `props.primaryCta.label`). Items of a `list` field are described by
 * `itemFields`, whose paths are relative to one item (`question`); a list of
 * primitives has one item field with path ''.
 */
import { defaultBlockRegistry, type BlockType } from '@yourwei/site-builder';

export type FormFieldKind =
  | 'text'
  | 'textarea'
  | 'richtext'
  | 'number'
  | 'money_cents'
  | 'boolean'
  | 'select'
  | 'url'
  | 'image'
  | 'list'
  | 'color';

export interface FormField {
  path: string;
  label: string;
  kind: FormFieldKind;
  required: boolean;
  options?: string[];
  max?: number;
  itemFields?: FormField[];
  help?: string;
}

export interface BlockFormSchema {
  type: BlockType;
  label: string;
  fields: FormField[];
}

/** Keys that are bookkeeping, never shown: the server fills them (see fillListItemIds). */
const INTERNAL_KEYS = new Set(['id', 'type', 'order', 'index', 'mountPointId', 'targetDrawerId']);

/**
 * Machine-set or security-sensitive fields kept out of the forms: on-chain
 * verification records and proof-of-creation data must come from a verifier,
 * never from a merchant typing "verified"; cloaking seeds and raw SVG markup
 * are compiler internals.
 */
const HIDDEN_KEYS = new Set(['verification', 'proofOfCreation', 'canvasSeed', 'cloakedUrl', 'cloakedMediaUrl', 'logoSvgIcon', 'cryptoPrices']);

/** Parents whose plain `url` child is a media file rather than a link target. */
const MEDIA_PARENTS = new Set(['background', 'gallery', 'media', 'image', 'images']);

const IMAGE_KEY_RE = /^(image|avatar|poster|photo|thumbnail|favicon|signatureImage|logoImage|ogImage|media|cloakedMedia|cloaked)Url$/i;
const URL_KEY_RE = /(Url|Href|Link)$|^(url|href|link)$/;
const RICH_KEY_RE = /Html$/;
const COLOR_KEY_RE = /colou?r$/i;
const MONEY_KEY_RE = /Cents$/;
const LONG_TEXT_KEY_RE = /^(description|subtitle|body|quote|answer|leadParagraph|text|content|copyrightNotice|tooltipText|summary|bio|excerpt)$/i;

const ACRONYMS: Record<string, string> = {
  cta: 'CTA', url: 'URL', seo: 'SEO', faq: 'FAQ', id: 'ID', og: 'OG', bps: '(basis points)', usd: 'USD', html: '',
};

/** `primaryCta` -> "Primary CTA", `priceCents` -> "Price", `narrativeHtml` -> "Narrative". */
export function humanizeKey(key: string): string {
  const stripped = key.replace(/Cents$/, '').replace(/Html$/, '') || key;
  const words = stripped
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const a = ACRONYMS[w.toLowerCase()];
      return a !== undefined ? a : w.toLowerCase();
    })
    .filter(Boolean);
  if (words.length === 0) return key;
  const first = words[0]!;
  words[0] = first.charAt(0).toUpperCase() + first.slice(1);
  return words.join(' ');
}

type AnyDef = { typeName?: string; [k: string]: unknown };
type AnySchema = { _def: AnyDef } & Record<string, unknown>;

function def(s: unknown): AnyDef {
  return ((s as AnySchema | undefined)?._def ?? {}) as AnyDef;
}

interface Unwrapped {
  schema: AnySchema;
  optional: boolean;
  hasDefault: boolean;
  nullable: boolean;
}

/** Peels wrappers off a schema, remembering optional/default/nullable. */
function unwrap(s: unknown): Unwrapped {
  let cur = s as AnySchema;
  let optional = false;
  let hasDefault = false;
  let nullable = false;
  for (let guard = 0; guard < 20; guard++) {
    const d = def(cur);
    switch (d.typeName) {
      case 'ZodOptional':
        optional = true;
        cur = d.innerType as AnySchema;
        continue;
      case 'ZodNullable':
        nullable = true;
        cur = d.innerType as AnySchema;
        continue;
      case 'ZodDefault':
        hasDefault = true;
        cur = d.innerType as AnySchema;
        continue;
      case 'ZodCatch':
      case 'ZodReadonly':
        cur = d.innerType as AnySchema;
        continue;
      case 'ZodEffects':
        cur = d.schema as AnySchema;
        continue;
      case 'ZodBranded':
        cur = d.type as AnySchema;
        continue;
      case 'ZodPipeline':
        cur = d.in as AnySchema;
        continue;
      default:
        return { schema: cur, optional, hasDefault, nullable };
    }
  }
  return { schema: cur, optional, hasDefault, nullable };
}

function checkValue(s: AnySchema, kind: 'max' | 'min'): number | undefined {
  const checks = (def(s).checks as Array<{ kind: string; value?: number }> | undefined) ?? [];
  const c = checks.find((x) => x.kind === kind);
  return typeof c?.value === 'number' ? c.value : undefined;
}

function arrayMax(s: AnySchema): number | undefined {
  const m = def(s).maxLength as { value?: number } | null | undefined;
  return typeof m?.value === 'number' ? m.value : undefined;
}

function objectShape(s: AnySchema): Record<string, unknown> {
  const shape = def(s).shape;
  return (typeof shape === 'function' ? (shape as () => Record<string, unknown>)() : (shape as Record<string, unknown>)) ?? {};
}

function literalValues(options: unknown[]): unknown[] | null {
  const out: unknown[] = [];
  for (const o of options) {
    const u = unwrap(o).schema;
    if (def(u).typeName !== 'ZodLiteral') return null;
    out.push(def(u).value);
  }
  return out;
}

function stringKind(key: string, max: number | undefined, parentKey: string): FormFieldKind {
  if (RICH_KEY_RE.test(key)) return 'richtext';
  if (COLOR_KEY_RE.test(key)) return 'color';
  if (IMAGE_KEY_RE.test(key)) return 'image';
  if (key === 'url' && MEDIA_PARENTS.has(parentKey)) return 'image';
  if (URL_KEY_RE.test(key)) return 'url';
  if (LONG_TEXT_KEY_RE.test(key) || (max !== undefined && max > 300)) return 'textarea';
  return 'text';
}

function joinPath(prefix: string, key: string): string {
  return prefix ? `${prefix}.${key}` : key;
}

/** Fields for one object schema, flattening nested objects into dotted paths. */
function objectFields(s: AnySchema, prefix: string, parentOptional: boolean, depth: number, parentKey = '', labelPrefix = ''): FormField[] {
  const out: FormField[] = [];
  for (const [key, child] of Object.entries(objectShape(s))) {
    if (INTERNAL_KEYS.has(key) || HIDDEN_KEYS.has(key)) continue;
    for (const f of fieldsFor(key, child, joinPath(prefix, key), parentOptional, depth, parentKey)) {
      out.push(labelPrefix && !f.label.startsWith(`${labelPrefix}: `) ? { ...f, label: `${labelPrefix}: ${f.label}` } : f);
    }
  }
  return out;
}

function fieldsFor(key: string, raw: unknown, path: string, parentOptional: boolean, depth: number, parentKey = ''): FormField[] {
  if (depth > 6) return [];
  const u = unwrap(raw);
  const s = u.schema;
  const required = !parentOptional && !u.optional && !u.hasDefault && !u.nullable;
  const label = humanizeKey(key);
  const tn = def(s).typeName;

  switch (tn) {
    case 'ZodString': {
      const max = checkValue(s, 'max');
      const kind = stringKind(key, max, parentKey);
      const f: FormField = { path, label, kind, required };
      if (max !== undefined) f.max = max;
      if (kind === 'richtext') f.help = 'Limited HTML: the compiler keeps only safe tags.';
      return [f];
    }
    case 'ZodNumber': {
      const kind: FormFieldKind = MONEY_KEY_RE.test(key) ? 'money_cents' : 'number';
      const f: FormField = { path, label, kind, required };
      const max = checkValue(s, 'max');
      if (max !== undefined) f.max = max;
      if (kind === 'money_cents') f.help = 'Integer amount in cents (1999 = $19.99).';
      return [f];
    }
    case 'ZodBoolean':
      return [{ path, label, kind: 'boolean', required }];
    case 'ZodEnum':
      return [{ path, label, kind: 'select', required, options: [...(def(s).values as string[])] }];
    case 'ZodNativeEnum':
      return [{ path, label, kind: 'select', required, options: Object.values(def(s).values as Record<string, string>).map(String) }];
    case 'ZodLiteral': {
      const v = def(s).value;
      return [{ path, label, kind: 'select', required, options: [String(v)], help: 'Fixed value.' }];
    }
    case 'ZodUnion': {
      const vals = literalValues(def(s).options as unknown[]);
      if (vals && vals.every((v) => typeof v === 'number')) {
        return [{ path, label, kind: 'number', required, max: Math.max(...(vals as number[])), help: `One of: ${vals.join(', ')}` }];
      }
      if (vals && vals.every((v) => typeof v === 'string')) {
        return [{ path, label, kind: 'select', required, options: vals as string[] }];
      }
      return [];
    }
    case 'ZodObject':
      // props' own fields keep plain labels; deeper objects prefix theirs ("Primary CTA: Label").
      return objectFields(s, path, parentOptional || u.optional || u.nullable, depth + 1, key, path === 'props' ? '' : label);
    case 'ZodArray': {
      const item = def(s).type;
      const itemFields = itemFieldsFor(key, item, depth + 1);
      if (!itemFields) return [];
      const f: FormField = { path, label, kind: 'list', required: required && (checkValue(s, 'min') ?? (def(s).minLength as { value?: number } | null)?.value ?? 0) > 0, itemFields };
      const max = arrayMax(s);
      if (max !== undefined) f.max = max;
      return [f];
    }
    default:
      return [];
  }
}

/** Describes one list item; null when the item type cannot be edited by a form. */
function itemFieldsFor(listKey: string, raw: unknown, depth: number): FormField[] | null {
  const s = unwrap(raw).schema;
  const tn = def(s).typeName;
  if (tn === 'ZodObject') return objectFields(s, '', false, depth, listKey);
  if (tn === 'ZodDiscriminatedUnion' || tn === 'ZodUnion') {
    const options = (tn === 'ZodDiscriminatedUnion'
      ? [...((def(s).options as unknown[]) ?? [])]
      : [...((def(s).options as unknown[]) ?? [])]).map((o) => unwrap(o).schema);
    if (!options.every((o) => def(o).typeName === 'ZodObject')) return null;
    const disc = tn === 'ZodDiscriminatedUnion' ? String(def(s).discriminator) : undefined;
    const merged = new Map<string, FormField>();
    if (disc) {
      const values = options.map((o) => String(def(unwrap(objectShape(o)[disc]).schema).value));
      merged.set(disc, { path: disc, label: humanizeKey(disc), kind: 'select', required: true, options: values, help: 'Choosing another kind keeps only the fields it uses.' });
    }
    for (const o of options) {
      for (const f of objectFields(o, '', false, depth)) {
        if (f.path === disc) continue;
        const prev = merged.get(f.path);
        // A field only some variants have is not required for the item as a whole;
        // shared fields take the loosest limit and the roomier editor.
        if (!prev) {
          merged.set(f.path, { ...f, required: false });
        } else {
          const max = prev.max === undefined || f.max === undefined ? undefined : Math.max(prev.max, f.max);
          const next: FormField = { ...prev, kind: prev.kind === 'textarea' || f.kind === 'textarea' ? 'textarea' : prev.kind };
          if (max === undefined) delete next.max; else next.max = max;
          merged.set(f.path, next);
        }
      }
    }
    return [...merged.values()];
  }
  // Primitive list: one anonymous field describing each entry.
  const singular = listKey.replace(/ies$/, 'y').replace(/s$/, '');
  const fields = fieldsFor(singular, raw, '', false, depth);
  if (fields.length !== 1) return null;
  return [{ ...fields[0]!, path: '', required: true }];
}

/** Form for one block schema (the registered `{id, type, order, ..., props}` object). */
export function blockFormSchemaFor(type: BlockType, label: string, schema: unknown): BlockFormSchema {
  const s = unwrap(schema).schema;
  const fields: FormField[] = [];
  const shape = objectShape(s);
  if (shape.visible) fields.push({ path: 'visible', label: 'Visible', kind: 'boolean', required: false });
  if (shape.props) fields.push(...fieldsFor('props', shape.props, 'props', false, 0));
  if (shape.styles) {
    const styles = unwrap(shape.styles).schema;
    for (const f of objectFields(styles, 'styles', true, 1)) fields.push({ ...f, label: `Style: ${f.label}` });
  }
  return { type, label, fields };
}

let cached: BlockFormSchema[] | null = null;

/** One form per registered block type, in registry order. Deterministic, so cached. */
export function generateBlockFormSchemas(): BlockFormSchema[] {
  if (!cached) {
    cached = defaultBlockRegistry.getAll().map((d) => blockFormSchemaFor(d.type, d.name, d.schema));
  }
  return structuredClone(cached);
}

/** Generic form for any zod object schema (products, services). */
export function objectFormFields(schema: unknown): FormField[] {
  return objectFields(unwrap(schema).schema, '', false, 0);
}

// ---------------------------------------------------------------------------
// Bookkeeping the forms hide: list items need ids/indices the merchant never
// types. Applied to drafts before validation so "add item" in the UI can send
// an object without them.
// ---------------------------------------------------------------------------

let idCounter = 0;
function freshId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

function fillWithSchema(value: unknown, raw: unknown, key: string, depth: number): void {
  if (depth > 8 || value === null || typeof value !== 'object') return;
  const s = unwrap(raw).schema;
  const tn = def(s).typeName;
  if (tn === 'ZodObject' && !Array.isArray(value)) {
    const shape = objectShape(s);
    for (const [k, child] of Object.entries(shape)) {
      fillWithSchema((value as Record<string, unknown>)[k], child, k, depth + 1);
    }
    return;
  }
  if (tn === 'ZodArray' && Array.isArray(value)) {
    const item = unwrap(def(s).type).schema;
    const itemShape = def(item).typeName === 'ZodObject' ? objectShape(item) : null;
    value.forEach((v, i) => {
      if (itemShape && v && typeof v === 'object' && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if ('id' in itemShape && (typeof o.id !== 'string' || o.id.length === 0)) o.id = freshId(key.replace(/[^A-Za-z0-9]/g, '').slice(0, 24) || 'item');
        if ('index' in itemShape && (typeof o.index !== 'number')) o.index = i;
        if ('order' in itemShape && (typeof o.order !== 'number')) o.order = i;
      }
      fillWithSchema(v, item, key, depth + 1);
    });
  }
}

/**
 * Fills missing `id` / `index` / `order` on list items inside every block of
 * every page, per that block's schema. Also renumbers block `order` to the
 * array position and gives id-less blocks an id. Mutates and returns `draft`.
 */
export function fillDraftBookkeeping<T>(draft: T): T {
  const pages = (draft as { pages?: unknown })?.pages;
  if (!Array.isArray(pages)) return draft;
  for (const page of pages) {
    if (!page || typeof page !== 'object') continue;
    const p = page as Record<string, unknown>;
    const all: unknown[] = [p.header, ...(Array.isArray(p.blocks) ? p.blocks : []), p.footer];
    if (Array.isArray(p.blocks)) {
      p.blocks.forEach((b, i) => {
        if (b && typeof b === 'object') {
          const o = b as Record<string, unknown>;
          o.order = i;
          if (typeof o.id !== 'string' || o.id.length === 0) o.id = freshId(String(o.type ?? 'block').toLowerCase());
        }
      });
    }
    for (const b of all) {
      if (!b || typeof b !== 'object') continue;
      const type = (b as { type?: unknown }).type;
      const d = typeof type === 'string' ? defaultBlockRegistry.get(type as BlockType) : undefined;
      if (d) fillWithSchema(b, d.schema, 'block', 0);
    }
  }
  return draft;
}
