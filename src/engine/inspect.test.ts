import { describe, expect, it } from "vitest";
import { coverage, unbalancedTags } from "./inspect";

describe("unbalancedTags（模板的标签配不配对）", () => {
  it("都配上的、自闭合的、不用闭合的，都没有问题", () => {
    expect(unbalancedTags("<div></div>")).toEqual([]);
    expect(unbalancedTags('<div class="panel" data-hit><launcher-input /><result-list /></div>')).toEqual([]);
    expect(unbalancedTags('<div><img src="a.png"><br><input><span>x</span></div>')).toEqual([]);
    expect(unbalancedTags("<result-list><template #item=\"{ item }\"><span>{{ item.title }}</span></template></result-list>")).toEqual([]);
  });

  it("引号里的 > 和注释里的标签都不算", () => {
    expect(unbalancedTags('<div title="a > b"></div>')).toEqual([]);
    expect(unbalancedTags("<div>{{ a > b }}</div>")).toEqual([]);
    expect(unbalancedTags("<!-- <div> 没闭合也没关系 -->\n<div></div>")).toEqual([]);
  });

  it("没闭合的标签，到下一个闭合标签被截断", () => {
    expect(unbalancedTags("<div><span>文字</div>")).toEqual(["第 1 行的 <span> 没有闭合，到第 1 行的 </div> 就被截断了"]);
    expect(unbalancedTags("<div><span>a<p>b</div>")).toEqual([
      "第 1 行的 <span> 没有闭合，到第 1 行的 </div> 就被截断了",
      "第 1 行的 <p> 没有闭合，到第 1 行的 </div> 就被截断了",
    ]);
  });

  it("多出来的闭合标签", () => {
    expect(unbalancedTags("<div></span></div>")).toEqual(["第 1 行的 </span> 前面没有和它配对的 <span>"]);
  });

  it("到末尾还没闭合的，行号说得清是哪一行", () => {
    expect(unbalancedTags("<div>\n  <launcher-input />\n  <span class=\"mark\">文字\n</div>")).toEqual([
      "第 3 行的 <span> 没有闭合，到第 4 行的 </div> 就被截断了",
    ]);
    expect(unbalancedTags("<div>\n<p>文字")).toEqual(["第 2 行的 <p> 没有闭合", "第 1 行的 <div> 没有闭合"]);
  });

  it("大小写不敏感", () => {
    expect(unbalancedTags("<DIV><Span>x</span></div>")).toEqual([]);
  });
});

describe("coverage（元素矩形里有多大比例落在命中区域里）", () => {
  // 10×8 的掩码：左边 5 列是实体
  const width = 10;
  const height = 8;
  const regions = Uint8Array.from({ length: width * height }, (_, index) => (index % width < 5 ? 1 : 0));

  it("全在里面、全在外面、一半在里面", () => {
    expect(coverage(regions, width, height, { left: 0, top: 0, right: 5, bottom: 8 })).toBe(100);
    expect(coverage(regions, width, height, { left: 5, top: 0, right: 10, bottom: 8 })).toBe(0);
    expect(coverage(regions, width, height, { left: 0, top: 0, right: 10, bottom: 8 })).toBe(50);
  });

  it("和窗口不相交的部分不算：只看落在窗口里的那一块", () => {
    expect(coverage(regions, width, height, { left: -40, top: 0, right: 5, bottom: 8 })).toBe(100);
    expect(coverage(regions, width, height, { left: 0, top: 0, right: 5, bottom: 100 })).toBe(100);
    // 完全在窗口外面：不算问题
    expect(coverage(regions, width, height, { left: 50, top: 50, right: 60, bottom: 60 })).toBe(100);
  });
});
