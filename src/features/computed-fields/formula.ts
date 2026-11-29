// FLD-12: the formula of a computed field. A small closed grammar over the record's own number, amount and date fields;
// never arbitrary SQL, never a string eval. The database parses and evaluates the same grammar (migration computed_fields:
// app.formula_parse, app.formula_check, app.formula_eval); both run tests/unit/fixtures/computed-formulas.json (unit test
// computed-fields and db test 418), and the db test compares every parsed tree with this file's.
//
//   expr    := term (('+' | '-') term)*
//   term    := unary (('*' | '/') unary)*
//   unary   := '-' unary | primary
//   primary := NUMBER | '{' key '}' | name '(' [expr (',' expr)*] ')' | '(' expr ')'
//
// NUMBER: 1..15 digits, optionally '.' and 1..15 digits. key: a custom field's key ([a-z][a-z0-9_]{0,39}) or
// "builtin:<name>". Functions (names in any letter case): round(x) / round(x, n) with n a whole number 0..4 (half away
// from zero), days(from, to) = whole days from one date to the other, if_empty(x, y) = x unless it is empty, today() =
// the business's day. Two types: number and date; + - * / take numbers only; the result must be a number.
// Empty: an empty input makes every operation empty (if_empty excepted); dividing by zero is empty; any step past
// 10^15 in size is empty; a stored input past 10^15 is empty and an input counts to 10 decimals, so no record's data can
// make the evaluation fail. Limits: 500 characters, 200 tokens, nesting 20, 20 field references.

export const FORMULA_MAX_LENGTH = 500;
export const FORMULA_MAX_TOKENS = 200;
export const FORMULA_MAX_DEPTH = 20;
export const FORMULA_MAX_REFS = 20;
export const FORMULA_MAX_ABS = 1e15;

export type FormulaNode =
  | { t: "num"; v: number }
  | { t: "ref"; k: string }
  | { t: "neg"; a: FormulaNode }
  | { t: "op"; o: "+" | "-" | "*" | "/"; a: FormulaNode; b: FormulaNode }
  | { t: "fn"; f: FormulaFunction; args: FormulaNode[] };

export const FORMULA_FUNCTIONS = ["round", "days", "if_empty", "today"] as const;
export type FormulaFunction = (typeof FORMULA_FUNCTIONS)[number];

export const FORMULA_ERRORS = [
  "too_long", "syntax", "too_many_tokens", "unknown_function", "arity", "round_digits", "too_deep",
  "too_many_fields", "unknown_field", "type", "result_type",
] as const;
export type FormulaError = (typeof FORMULA_ERRORS)[number];

export const FORMULA_ERROR_TEXT: Record<FormulaError, string> = {
  too_long: "הנוסחה ארוכה מדי (עד 500 תווים).",
  syntax: "הנוסחה לא כתובה נכון. בדקו סוגריים, פעולות ושמות שדות בתוך { }.",
  too_many_tokens: "הנוסחה ארוכה מדי.",
  unknown_function: "יש בנוסחה פעולה לא מוכרת. אפשר להשתמש ב-round, days, if_empty ו-today.",
  arity: "מספר הערכים בפעולה לא נכון: round(x) או round(x, ספרות), days(מתאריך, עד תאריך), if_empty(x, y), today().",
  round_digits: "מספר הספרות ב-round הוא מספר שלם מ-0 עד 4.",
  too_deep: "יש בנוסחה יותר מדי סוגריים זה בתוך זה.",
  too_many_fields: "אפשר להשתמש בעד 20 שדות בנוסחה.",
  unknown_field: "אחד השדות בנוסחה לא קיים, מוסתר, או שאינו מספר, סכום או תאריך.",
  type: "אפשר לחשב רק מספרים. תאריכים משמשים רק בתוך days() או if_empty().",
  result_type: "תוצאת הנוסחה צריכה להיות מספר. לתאריכים משתמשים ב-days().",
};

export class FormulaFailure extends Error {
  constructor(readonly code: FormulaError) {
    super(code);
  }
}

type Token = { t: "num"; v: number; raw: string } | { t: "ref"; k: string } | { t: "id"; v: string } | { t: "+" | "-" | "*" | "/" | "(" | ")" | "," };

const REF_RE = /^(builtin:[a-z_]{1,40}|[a-z][a-z0-9_]{0,39})$/;
const NUMBER_RE = /^[0-9]{1,15}(\.[0-9]{1,15})?/;
const NAME_RE = /^[A-Za-z_]+/;
const SPACE = new Set([" ", "\t", "\r", "\n"]);

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < text.length) {
    const c = text[pos];
    if (SPACE.has(c)) {
      pos += 1;
      continue;
    }
    if (c === "{") {
      const end = text.indexOf("}", pos);
      if (end < 0) throw new FormulaFailure("syntax");
      const key = text.slice(pos + 1, end);
      if (!REF_RE.test(key)) throw new FormulaFailure("syntax");
      tokens.push({ t: "ref", k: key });
      pos = end + 1;
    } else if (c >= "0" && c <= "9") {
      const match = NUMBER_RE.exec(text.slice(pos))!;
      const next = text[pos + match[0].length];
      if (next !== undefined && ((next >= "0" && next <= "9") || next === ".")) throw new FormulaFailure("syntax");
      tokens.push({ t: "num", v: Number(match[0]), raw: match[0] });
      pos += match[0].length;
    } else if (NAME_RE.test(c)) {
      const match = NAME_RE.exec(text.slice(pos))!;
      tokens.push({ t: "id", v: match[0].toLowerCase() });
      pos += match[0].length;
    } else if ("+-*/(),".includes(c)) {
      tokens.push({ t: c as "+" });
      pos += 1;
    } else {
      throw new FormulaFailure("syntax");
    }
    if (tokens.length > FORMULA_MAX_TOKENS) throw new FormulaFailure("too_many_tokens");
  }
  return tokens;
}

const ARITY: Record<FormulaFunction, [number, number]> = { round: [1, 2], days: [2, 2], if_empty: [2, 2], today: [0, 0] };

function isFunction(name: string): name is FormulaFunction {
  return (FORMULA_FUNCTIONS as readonly string[]).includes(name);
}

/** The formula's tree, or the first problem's code (the database answers the same: app.formula_parse). */
export function parseFormula(text: string): { ast: FormulaNode } | { error: FormulaError } {
  try {
    if ([...text].length > FORMULA_MAX_LENGTH) throw new FormulaFailure("too_long");
    const tokens = tokenize(text);
    let pos = 0;
    // the text of each number literal (round's digits must be written as a whole number: 2, never 2.0)
    const literal = new WeakMap<FormulaNode, string>();
    const peek = () => tokens[pos];
    const expect = (t: Token["t"]) => {
      if (peek()?.t !== t) throw new FormulaFailure("syntax");
      pos += 1;
    };

    const expr = (depth: number): FormulaNode => {
      let left = term(depth);
      while (peek()?.t === "+" || peek()?.t === "-") {
        const o = peek()!.t as "+" | "-";
        pos += 1;
        left = { t: "op", o, a: left, b: term(depth) };
      }
      return left;
    };
    const term = (depth: number): FormulaNode => {
      let left = unary(depth);
      while (peek()?.t === "*" || peek()?.t === "/") {
        const o = peek()!.t as "*" | "/";
        pos += 1;
        left = { t: "op", o, a: left, b: unary(depth) };
      }
      return left;
    };
    const unary = (depth: number): FormulaNode => {
      if (depth > FORMULA_MAX_DEPTH) throw new FormulaFailure("too_deep");
      if (peek()?.t === "-") {
        pos += 1;
        return { t: "neg", a: unary(depth + 1) };
      }
      return primary(depth);
    };
    const primary = (depth: number): FormulaNode => {
      const token = peek();
      if (!token) throw new FormulaFailure("syntax");
      pos += 1;
      if (token.t === "num") {
        const node: FormulaNode = { t: "num", v: token.v };
        literal.set(node, token.raw);
        return node;
      }
      if (token.t === "ref") return { t: "ref", k: token.k };
      if (token.t === "(") {
        const inner = expr(depth + 1);
        expect(")");
        return inner;
      }
      if (token.t === "id") {
        if (!isFunction(token.v)) throw new FormulaFailure("unknown_function");
        const f = token.v;
        expect("(");
        const args: FormulaNode[] = [];
        if (peek()?.t === ")") {
          pos += 1;
        } else {
          for (;;) {
            args.push(expr(depth + 1));
            if (peek()?.t === ",") {
              pos += 1;
              continue;
            }
            expect(")");
            break;
          }
        }
        const [min, max] = ARITY[f];
        if (args.length < min || args.length > max) throw new FormulaFailure("arity");
        if (f === "round" && args.length === 2) {
          const digits = args[1];
          if (digits.t !== "num" || !/^[0-9]+$/.test(literal.get(digits) ?? "") || Number(literal.get(digits)) > 4) throw new FormulaFailure("round_digits");
        }
        return { t: "fn", f, args };
      }
      throw new FormulaFailure("syntax");
    };

    const ast = expr(0);
    if (pos < tokens.length) throw new FormulaFailure("syntax");
    if (formulaRefs(ast).length > FORMULA_MAX_REFS) throw new FormulaFailure("too_many_fields");
    return { ast };
  } catch (error) {
    if (error instanceof FormulaFailure) return { error: error.code };
    throw error;
  }
}

/** Every field reference, left to right (repeats kept). */
export function formulaRefs(node: FormulaNode): string[] {
  switch (node.t) {
    case "num":
      return [];
    case "ref":
      return [node.k];
    case "neg":
      return formulaRefs(node.a);
    case "op":
      return [...formulaRefs(node.a), ...formulaRefs(node.b)];
    case "fn":
      return node.args.flatMap(formulaRefs);
  }
}

export type FormulaValueType = "number" | "date";

/** Null when the tree fits the inputs' types and gives a number; else the first problem (= app.formula_check). */
export function checkFormula(ast: FormulaNode, types: Record<string, FormulaValueType>): FormulaError | null {
  const typeOf = (node: FormulaNode): FormulaValueType => {
    switch (node.t) {
      case "num":
        return "number";
      case "ref": {
        const type = Object.prototype.hasOwnProperty.call(types, node.k) ? types[node.k] : undefined;
        if (!type) throw new FormulaFailure("unknown_field");
        return type;
      }
      case "neg":
        if (typeOf(node.a) !== "number") throw new FormulaFailure("type");
        return "number";
      case "op":
        if (typeOf(node.a) !== "number") throw new FormulaFailure("type");
        if (typeOf(node.b) !== "number") throw new FormulaFailure("type");
        return "number";
      case "fn":
        if (node.f === "today") return "date";
        if (node.f === "round") {
          if (typeOf(node.args[0]) !== "number") throw new FormulaFailure("type");
          return "number";
        }
        if (node.f === "days") {
          if (typeOf(node.args[0]) !== "date") throw new FormulaFailure("type");
          if (typeOf(node.args[1]) !== "date") throw new FormulaFailure("type");
          return "number";
        }
        {
          const first = typeOf(node.args[0]);
          if (typeOf(node.args[1]) !== first) throw new FormulaFailure("type");
          return first;
        }
    }
  };
  try {
    return typeOf(ast) === "number" ? null : "result_type";
  } catch (error) {
    if (error instanceof FormulaFailure) return error.code;
    throw error;
  }
}

/** Half away from zero to n decimals, on the shortest decimal form of the number (so 1.005 rounds to 1.01, as numeric). */
export function roundHalfAway(value: number, digits: number): number {
  const abs = Math.abs(value);
  // the shortest decimal form may carry its own exponent (1.00000000000000e+15): shift that exponent
  const [mantissa, exponent = "0"] = abs.toPrecision(15).split("e");
  const shifted = Math.round(Number(`${mantissa}e${Number(exponent) + digits}`));
  // shifted back the same way, through the decimal text (dividing would add float noise: 1e25 / 1e10)
  const [back, backExponent = "0"] = String(shifted).split("e");
  const result = Number(`${back}e${Number(backExponent) - digits}`);
  return value < 0 && result !== 0 ? -result : result;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function dayNumber(date: string): number | null {
  const match = DATE_RE.exec(date);
  if (!match) return null;
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  // an impossible day (2026-02-30) is not a date (app.formula_date)
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date) return null;
  return at.getTime() / 86_400_000;
}

export type FormulaInputs = Record<string, number | string | null | undefined>;

/** The value of a checked tree (= app.formula_eval): a number, a date (YYYY-MM-DD) inside, or null for empty. */
export function evaluateFormula(ast: FormulaNode, values: FormulaInputs, today: string): number | null {
  // numeric has no negative zero
  const guard = (value: number): number | null =>
    Number.isFinite(value) && Math.abs(value) <= FORMULA_MAX_ABS ? (value === 0 ? 0 : value) : null;
  const run = (node: FormulaNode): number | string | null => {
    switch (node.t) {
      case "num":
        return node.v;
      case "ref": {
        const value = Object.prototype.hasOwnProperty.call(values, node.k) ? values[node.k] : null;
        if (typeof value === "number") {
          // a stored value past 10^15 (or not finite) is empty; inputs count to 10 decimals (= app.formula_eval)
          return Number.isFinite(value) && Math.abs(value) <= FORMULA_MAX_ABS ? roundHalfAway(value, 10) : null;
        }
        // text is a value only as a date (a text stored in a number field is empty, so if_empty falls back)
        return typeof value === "string" && dayNumber(value) !== null ? value : null;
      }
      case "neg": {
        const a = run(node.a);
        return typeof a === "number" ? guard(-a) : null;
      }
      case "op": {
        const a = run(node.a);
        const b = run(node.b);
        if (typeof a !== "number" || typeof b !== "number") return null;
        if (node.o === "+") return guard(a + b);
        if (node.o === "-") return guard(a - b);
        if (node.o === "*") return guard(a * b);
        return b === 0 ? null : guard(a / b);
      }
      case "fn": {
        if (node.f === "today") return today;
        if (node.f === "round") {
          const a = run(node.args[0]);
          if (typeof a !== "number") return null;
          const digits = node.args.length === 2 && node.args[1].t === "num" ? node.args[1].v : 0;
          return guard(roundHalfAway(a, digits));
        }
        if (node.f === "days") {
          const from = run(node.args[0]);
          const to = run(node.args[1]);
          const a = typeof from === "string" ? dayNumber(from) : null;
          const b = typeof to === "string" ? dayNumber(to) : null;
          return a === null || b === null ? null : Math.round(b - a);
        }
        const first = run(node.args[0]);
        return first !== null ? first : run(node.args[1]);
      }
    }
  };
  const result = run(ast);
  return typeof result === "number" ? guard(result) : null;
}
