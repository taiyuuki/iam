/**
 * 算一个四则运算式：加减乘除、百分号（取余）、乘方、括号、一元正负号。
 * 不是算式就返回 null，这样“13800138000”这样的号码不会被当成计算。
 */

type Token = { kind: "number"; value: number } | { kind: "op"; text: string };

/** 看起来像不像算式：只有数字和运算符，并且数字后面跟着一个运算符 */
export function looksLikeArithmetic(input: string): boolean {
  return /^[0-9+\-*/%^().×÷\s]+$/.test(input) && /\d\s*[+\-*/%^×÷]/.test(input);
}

export function evaluate(input: string): number | null {
  const tokens = tokenize(input);
  if (!tokens) return null;
  const parser = new Parser(tokens);
  try {
    const value = parser.expression();
    return parser.done() && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** 去掉浮点运算带出来的尾巴：0.1 + 0.2 显示成 0.3 */
export function formatNumber(value: number): string {
  return String(Number(value.toPrecision(12)));
}

function tokenize(input: string): Token[] | null {
  const text = input.replace(/×/g, "*").replace(/÷/g, "/");
  const tokens: Token[] = [];
  let rest = text;
  while (rest.length > 0) {
    const number = /^(\d+(\.\d+)?|\.\d+)/.exec(rest);
    if (number) {
      tokens.push({ kind: "number", value: Number(number[0]) });
      rest = rest.slice(number[0].length);
    } else if (/^[+\-*/%^()]/.test(rest)) {
      tokens.push({ kind: "op", text: rest[0] });
      rest = rest.slice(1);
    } else if (/^\s/.test(rest)) {
      rest = rest.slice(1);
    } else {
      return null;
    }
  }
  return tokens;
}

/**
 * 递归下降：
 *   式子 := 项 ((+|-) 项)*
 *   项   := 幂 ((*|/|%) 幂)*
 *   幂   := 一元 (^ 幂)?            右结合：2^3^2 是 2^(3^2)
 *   一元 := (+|-) 一元 | 基础
 *   基础 := 数字 | ( 式子 )
 */
class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  expression(): number {
    let value = this.term();
    while (this.peek("+-")) value = this.take() === "+" ? value + this.term() : value - this.term();
    return value;
  }

  done(): boolean {
    return this.index === this.tokens.length;
  }

  private term(): number {
    let value = this.power();
    while (this.peek("*/%")) {
      const operator = this.take();
      const right = this.power();
      if (operator === "*") value *= right;
      else if (operator === "/") value /= right;
      else value %= right;
    }
    return value;
  }

  private power(): number {
    const base = this.unary();
    if (this.peek("^")) {
      this.take();
      return base ** this.power();
    }
    return base;
  }

  private unary(): number {
    if (this.peek("+-")) return this.take() === "-" ? -this.unary() : this.unary();
    return this.primary();
  }

  private primary(): number {
    const token = this.tokens[this.index];
    if (!token) throw new Error("算式不完整");
    if (token.kind === "number") {
      this.index++;
      return token.value;
    }
    if (token.kind === "op" && token.text === "(") {
      this.index++;
      const value = this.expression();
      const closing = this.tokens[this.index];
      if (closing?.kind !== "op" || closing.text !== ")") throw new Error("缺右括号");
      this.index++;
      return value;
    }
    throw new Error("意料之外的内容");
  }

  /** 下一个符号是不是这几个之一 */
  private peek(operators: string): boolean {
    const token = this.tokens[this.index];
    return token?.kind === "op" && operators.includes(token.text);
  }

  private take(): string {
    const token = this.tokens[this.index++];
    if (token?.kind !== "op") throw new Error("意料之外的内容");
    return token.text;
  }
}
