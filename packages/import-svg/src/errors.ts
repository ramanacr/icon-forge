/** One unsupported construct found while validating an SVG (names only; attribute values are never carried). */
export interface ImportItem {
  code: string;
  kind: 'element' | 'attribute';
  /** The element name, or the attribute name for `kind: 'attribute'`. */
  name: string;
  /** The element carrying an attribute, for `kind: 'attribute'`. */
  element?: string;
  line?: number;
  column?: number;
}

/** What failed, by name only. Names are sanitized when created; values of attributes are never recorded. */
export interface ImportDetail {
  element?: string;
  attribute?: string;
  /** Every unsupported element and attribute found in the file (capped), the first one being the failure itself. */
  items?: ImportItem[];
  /** How many unsupported items were found in total, when `items` was capped. */
  total?: number;
}

const MAX_NAME = 48;

/**
 * Make a markup name safe to show: control, format (including bidirectional override/isolate and zero-width),
 * line/paragraph separator, private-use, unassigned and space characters are removed and the length is capped.
 */
export function sanitizeName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  const clean = text.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Z}]/gu, '');
  const characters = Array.from(clean);
  return characters.length > MAX_NAME ? `${characters.slice(0, MAX_NAME).join('')}…` : clean;
}

/** Sanitize every name in a detail record (idempotent), dropping anything that is not a name or a bounded item list. */
export function sanitizeDetail(detail: ImportDetail | undefined): ImportDetail {
  if (!detail) return {};
  const result: ImportDetail = {};
  if (typeof detail.element === 'string') result.element = sanitizeName(detail.element);
  if (typeof detail.attribute === 'string') result.attribute = sanitizeName(detail.attribute);
  if (Array.isArray(detail.items)) {
    result.items = detail.items.slice(0, 20).map((item): ImportItem => ({
      code: String(item.code).slice(0, 64), kind: item.kind === 'attribute' ? 'attribute' : 'element',
      name: sanitizeName(item.name), ...(item.element === undefined ? {} : { element: sanitizeName(item.element) }),
      ...(Number.isSafeInteger(item.line) ? { line: item.line! } : {}),
      ...(Number.isSafeInteger(item.column) ? { column: item.column! } : {}),
    }));
  }
  if (Number.isSafeInteger(detail.total)) result.total = detail.total!;
  return result;
}

/** Import failure with a stable `import.*` code as its message and, when known, the 1-based source position. */
export class ImportError extends TypeError {
  readonly detail: ImportDetail;
  constructor(code: string, readonly line?: number, readonly column?: number, detail?: ImportDetail) {
    super(code);
    this.name = 'ImportError';
    this.detail = sanitizeDetail(detail);
  }
}

/** A failure that names an element and, optionally, one of its attributes. */
export function namedError(code: string, element: string, attribute?: string): ImportError {
  return new ImportError(code, undefined, undefined, { element, ...(attribute === undefined ? {} : { attribute }) });
}

export interface SourcePosition { line: number; column: number }

/** Attach a source position to an import failure unless a deeper frame already did. */
export function locateError(error: unknown, position: SourcePosition | undefined): unknown {
  if (!position || !(error instanceof Error) || (error instanceof ImportError && error.line !== undefined)) return error;
  return new ImportError(error.message, position.line, position.column, error instanceof ImportError ? error.detail : undefined);
}
