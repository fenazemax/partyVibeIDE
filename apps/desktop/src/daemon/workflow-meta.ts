import vm from 'node:vm';
import {
  WORKFLOW_VALID_TRIGGERS,
  type WorkflowJsonSchema,
  type WorkflowMeta,
  type WorkflowTrigger,
} from '@partyvibe/shared';

export interface ParsedWorkflowSource {
  meta: WorkflowMeta;
  bodyCode: string;
}

const VALID_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const VALID_SCHEMA_TYPES = new Set([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
]);

class StaticLiteralParser {
  private pos = 0;

  constructor(private readonly src: string) {}

  get index(): number {
    return this.pos;
  }

  skipTrivia(): void {
    const len = this.src.length;
    while (this.pos < len) {
      const ch = this.src[this.pos]!;
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\ufeff') {
        this.pos++;
        continue;
      }
      if (ch === '/' && this.src[this.pos + 1] === '/') {
        this.pos += 2;
        while (this.pos < len && this.src[this.pos] !== '\n') this.pos++;
        continue;
      }
      if (ch === '/' && this.src[this.pos + 1] === '*') {
        this.pos += 2;
        const end = this.src.indexOf('*/', this.pos);
        if (end < 0) {
          throw new Error('Незакрытый блочный комментарий /* ... */');
        }
        this.pos = end + 2;
        continue;
      }
      break;
    }
  }

  skipShebang(): void {
    if (this.src.startsWith('#!')) {
      const nl = this.src.indexOf('\n');
      this.pos = nl >= 0 ? nl + 1 : this.src.length;
    }
  }

  consumeKeyword(word: string): boolean {
    this.skipTrivia();
    if (!this.src.startsWith(word, this.pos)) return false;
    const after = this.src[this.pos + word.length];
    if (after && /[a-zA-Z0-9_$]/.test(after)) return false;
    this.pos += word.length;
    return true;
  }

  consumeChar(ch: string): boolean {
    this.skipTrivia();
    if (this.src[this.pos] === ch) {
      this.pos++;
      return true;
    }
    return false;
  }

  expectChar(ch: string): void {
    if (!this.consumeChar(ch)) {
      throw new Error(`Ожидался символ '${ch}' на позиции ${this.pos}`);
    }
  }

  parseValue(): unknown {
    this.skipTrivia();
    if (this.pos >= this.src.length) {
      throw new Error('Неожиданный конец файла при чтении meta');
    }
    const ch = this.src[this.pos]!;
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"' || ch === "'" || ch === '`') return this.parseString();
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    if (this.consumeKeyword('true')) return true;
    if (this.consumeKeyword('false')) return false;
    if (this.consumeKeyword('null')) return null;
    throw new Error(
      `meta должен содержать только статические литералы (неожиданный токен на позиции ${this.pos})`,
    );
  }

  private parseObject(): Record<string, unknown> {
    this.expectChar('{');
    const obj: Record<string, unknown> = {};
    this.skipTrivia();
    if (this.consumeChar('}')) return obj;

    while (true) {
      this.skipTrivia();
      if (this.consumeChar('}')) return obj;
      const key = this.parseKey();
      this.expectChar(':');
      const value = this.parseValue();
      obj[key] = value;
      this.skipTrivia();
      if (this.consumeChar(',')) {
        this.skipTrivia();
        if (this.consumeChar('}')) return obj;
        continue;
      }
      if (this.consumeChar('}')) return obj;
      throw new Error(`Ожидалась ',' или '}' в объекте meta на позиции ${this.pos}`);
    }
  }

  private parseKey(): string {
    this.skipTrivia();
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'" || ch === '`') {
      return this.parseString();
    }
    if (ch && /[a-zA-Z_$]/.test(ch)) {
      const start = this.pos;
      this.pos++;
      while (this.pos < this.src.length && /[a-zA-Z0-9_$]/.test(this.src[this.pos]!)) {
        this.pos++;
      }
      return this.src.slice(start, this.pos);
    }
    if (ch && ch >= '0' && ch <= '9') {
      return String(this.parseNumber());
    }
    throw new Error(`Ожидалось имя свойства в объекте meta на позиции ${this.pos}`);
  }

  private parseArray(): unknown[] {
    this.expectChar('[');
    const arr: unknown[] = [];
    this.skipTrivia();
    if (this.consumeChar(']')) return arr;

    while (true) {
      this.skipTrivia();
      if (this.consumeChar(']')) return arr;
      arr.push(this.parseValue());
      this.skipTrivia();
      if (this.consumeChar(',')) {
        this.skipTrivia();
        if (this.consumeChar(']')) return arr;
        continue;
      }
      if (this.consumeChar(']')) return arr;
      throw new Error(`Ожидалась ',' или ']' в массиве meta на позиции ${this.pos}`);
    }
  }

  private parseString(): string {
    const quote = this.src[this.pos]!;
    this.pos++;
    let out = '';
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos]!;
      if (ch === quote) {
        this.pos++;
        return out;
      }
      if (quote === '`' && ch === '$' && this.src[this.pos + 1] === '{') {
        throw new Error('Шаблонные интерполяции ${...} запрещены в статическом meta');
      }
      if (ch === '\\') {
        this.pos++;
        if (this.pos >= this.src.length) {
          throw new Error('Незакрытая escape-последовательность в строке meta');
        }
        const esc = this.src[this.pos]!;
        this.pos++;
        switch (esc) {
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case '\\':
            out += '\\';
            break;
          case '"':
            out += '"';
            break;
          case "'":
            out += "'";
            break;
          case '`':
            out += '`';
            break;
          case 'u': {
            if (this.src[this.pos] === '{') {
              const close = this.src.indexOf('}', this.pos + 1);
              if (close < 0) throw new Error('Некорректный unicode escape в meta');
              const codePoint = Number.parseInt(this.src.slice(this.pos + 1, close), 16);
              if (!Number.isFinite(codePoint)) throw new Error('Некорректный unicode escape в meta');
              out += String.fromCodePoint(codePoint);
              this.pos = close + 1;
            } else {
              const hex = this.src.slice(this.pos, this.pos + 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
                throw new Error('Некорректный \\uXXXX escape в meta');
              }
              out += String.fromCharCode(Number.parseInt(hex, 16));
              this.pos += 4;
            }
            break;
          }
          case '\r':
            if (this.src[this.pos] === '\n') this.pos++;
            break;
          case '\n':
            break;
          default:
            out += esc;
            break;
        }
        continue;
      }
      if ((quote === '"' || quote === "'") && (ch === '\n' || ch === '\r')) {
        throw new Error('Незакрытая строка в meta');
      }
      out += ch;
      this.pos++;
    }
    throw new Error('Незакрытая строка в meta');
  }

  private parseNumber(): number {
    const start = this.pos;
    if (this.src[this.pos] === '-') this.pos++;
    const digitStart = this.pos;
    while (this.pos < this.src.length && /[0-9]/.test(this.src[this.pos]!)) this.pos++;
    if (this.pos === digitStart) {
      throw new Error(`Некорректное число в meta на позиции ${start}`);
    }
    if (this.src[this.pos] === '.') {
      this.pos++;
      while (this.pos < this.src.length && /[0-9]/.test(this.src[this.pos]!)) this.pos++;
    }
    if (this.src[this.pos] === 'e' || this.src[this.pos] === 'E') {
      this.pos++;
      if (this.src[this.pos] === '+' || this.src[this.pos] === '-') this.pos++;
      while (this.pos < this.src.length && /[0-9]/.test(this.src[this.pos]!)) this.pos++;
    }
    const num = Number(this.src.slice(start, this.pos));
    if (!Number.isFinite(num)) {
      throw new Error(`Некорректное число в meta на позиции ${start}`);
    }
    return num;
  }
}

function validateSchemaStructure(raw: unknown, path: string): WorkflowJsonSchema {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${path}: JSON Schema должен быть объектом`);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type !== undefined) {
    const types = Array.isArray(obj.type) ? obj.type : [obj.type];
    for (const t of types) {
      if (typeof t !== 'string' || !VALID_SCHEMA_TYPES.has(t)) {
        throw new Error(`${path}.type: неизвестный тип '${String(t)}'`);
      }
    }
  }
  if (obj.properties !== undefined) {
    if (!obj.properties || typeof obj.properties !== 'object' || Array.isArray(obj.properties)) {
      throw new Error(`${path}.properties должен быть объектом`);
    }
    for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
      validateSchemaStructure(v, `${path}.properties.${k}`);
    }
  }
  if (obj.items !== undefined) {
    validateSchemaStructure(obj.items, `${path}.items`);
  }
  if (obj.required !== undefined) {
    if (!Array.isArray(obj.required) || !obj.required.every((r) => typeof r === 'string')) {
      throw new Error(`${path}.required должен быть массивом строк`);
    }
  }
  return obj as WorkflowJsonSchema;
}

function validateMetaObject(raw: unknown): WorkflowMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('export const meta должен быть объектом');
  }
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) {
    throw new Error('meta.name обязателен и должен быть непустой строкой');
  }
  if (!VALID_NAME_RE.test(name)) {
    throw new Error(
      `meta.name '${name}' содержит недопустимые символы (разрешены латиница, цифры, '.', '_', '-')`,
    );
  }

  const description =
    obj.description === undefined
      ? ''
      : typeof obj.description === 'string'
        ? obj.description.trim()
        : (() => {
            throw new Error('meta.description должен быть строкой');
          })();

  let triggers: WorkflowTrigger[];
  if (obj.triggers === undefined) {
    triggers = ['manual'];
  } else {
    if (!Array.isArray(obj.triggers) || obj.triggers.length === 0) {
      throw new Error('meta.triggers должен быть непустым массивом ("manual", "turn_finished")');
    }
    const seen = new Set<WorkflowTrigger>();
    triggers = [];
    for (const item of obj.triggers) {
      if (
        typeof item !== 'string' ||
        !(WORKFLOW_VALID_TRIGGERS as readonly string[]).includes(item)
      ) {
        throw new Error(
          `Неизвестный триггер '${String(item)}'. Допустимые: ${WORKFLOW_VALID_TRIGGERS.join(', ')}`,
        );
      }
      const tr = item as WorkflowTrigger;
      if (!seen.has(tr)) {
        seen.add(tr);
        triggers.push(tr);
      }
    }
  }

  let inputs: WorkflowJsonSchema | undefined;
  if (obj.inputs !== undefined) {
    const schema = validateSchemaStructure(obj.inputs, 'meta.inputs');
    if (schema.type !== undefined && schema.type !== 'object') {
      throw new Error('meta.inputs должен иметь type: "object"');
    }
    inputs = { type: 'object', ...schema };
  }

  return {
    name,
    description,
    triggers,
    ...(inputs ? { inputs } : {}),
  };
}

/**
 * Strips comments and string literals to check for forbidden static import/export declarations
 * in the workflow body without false positives inside strings or comments.
 */
function stripStringsAndComments(code: string): string {
  let out = '';
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      const end = code.indexOf('*/', i);
      i = end < 0 ? len : end + 2;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < len) {
        const c = code[i]!;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      out += '""';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Parses `export const meta = { ... }` statically WITHOUT executing any script code,
 * validates the metadata and checks body syntax cleanly.
 */
export function parseWorkflowSource(source: string): ParsedWorkflowSource {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('Файл workflow пустой');
  }

  const parser = new StaticLiteralParser(source);
  parser.skipShebang();
  parser.skipTrivia();

  if (!parser.consumeKeyword('export')) {
    throw new Error('Скрипт workflow должен начинаться с литерального `export const meta = { ... }`');
  }
  if (!parser.consumeKeyword('const')) {
    throw new Error('Ожидалось `export const meta = { ... }`');
  }
  if (!parser.consumeKeyword('meta')) {
    throw new Error('Ожидалось имя `meta` в `export const meta = { ... }`');
  }
  parser.expectChar('=');
  const rawMeta = parser.parseValue();
  parser.consumeChar(';');

  const meta = validateMetaObject(rawMeta);
  const bodyCode = source.slice(parser.index);

  const strippedBody = stripStringsAndComments(bodyCode);
  if (/(?:^|[;\n\r])\s*import\s+(?:[\w*{'"\s,]+from\s+|['"])/m.test(strippedBody)) {
    throw new Error('Импорт модулей (`import ...`) запрещён в песочнице workflow');
  }
  if (/(?:^|[;\n\r])\s*export\s+(?:default|const|let|var|function|class|\{)/m.test(strippedBody)) {
    throw new Error('Дополнительные `export` кроме `export const meta` не поддерживаются');
  }

  // Validate JavaScript syntax of the workflow body (compile-only, never executes code).
  try {
    // Wrap inside async function to allow top-level `await` and `return`.
    new vm.Script(`(async () => {\n${bodyCode}\n})`, {
      filename: `${meta.name}.js`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Синтаксическая ошибка в скрипте workflow: ${msg}`);
  }

  return { meta, bodyCode };
}
