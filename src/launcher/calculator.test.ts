import { describe, expect, it } from "vitest";
import { evaluate, formatNumber, looksLikeArithmetic } from "./calculator";

describe("looksLikeArithmetic", () => {
  it("数字后面跟着运算符才算", () => {
    expect(looksLikeArithmetic("12*34")).toBe(true);
    expect(looksLikeArithmetic("1 + 2")).toBe(true);
    expect(looksLikeArithmetic("2×3÷4")).toBe(true);
    expect(looksLikeArithmetic("(1+2)")).toBe(true);
  });

  it("只有数字不算：电话号码、小数不会被当成计算", () => {
    expect(looksLikeArithmetic("13800138000")).toBe(false);
    expect(looksLikeArithmetic("3.14")).toBe(false);
    expect(looksLikeArithmetic("-5")).toBe(false);
  });

  it("出现算式以外的字符就不算", () => {
    expect(looksLikeArithmetic("1e3")).toBe(false);
    expect(looksLikeArithmetic("12cm")).toBe(false);
    expect(looksLikeArithmetic("")).toBe(false);
  });
});

describe("evaluate", () => {
  it("四则运算、取余", () => {
    expect(evaluate("12*34")).toBe(408);
    expect(evaluate("7 ÷ 2 × 2")).toBe(7);
    expect(evaluate("10 % 3")).toBe(1);
  });

  it("先乘除后加减，括号优先", () => {
    expect(evaluate("2+3*4")).toBe(14);
    expect(evaluate("(2+3)*4")).toBe(20);
  });

  it("乘方是右结合的：2^3^2 是 2^(3^2)", () => {
    expect(evaluate("2^3^2")).toBe(512);
  });

  it("负号比乘方结合得紧：-2^2 是 (-2)^2", () => {
    expect(evaluate("-2^2")).toBe(4);
  });

  it("运算符后面的负号是一元负号", () => {
    expect(evaluate("2*-3")).toBe(-6);
    expect(evaluate("--4")).toBe(4);
  });

  it("小数点开头的数字也认", () => {
    expect(evaluate(".5+.5")).toBe(1);
  });

  it("不是算式、算式不完整、结果不是有限数，都返回 null", () => {
    expect(evaluate("1+")).toBeNull();
    expect(evaluate("1 2")).toBeNull();
    expect(evaluate("()")).toBeNull();
    expect(evaluate("1/0")).toBeNull();
    expect(evaluate("abc")).toBeNull();
  });
});

describe("formatNumber", () => {
  it("去掉浮点运算带出来的尾巴", () => {
    expect(formatNumber(0.1 + 0.2)).toBe("0.3");
    expect(formatNumber(408)).toBe("408");
  });

  it("最多留 12 位有效数字", () => {
    const third = evaluate("1/3");
    expect(third).not.toBeNull();
    expect(formatNumber(third!)).toBe("0.333333333333");
  });
});
