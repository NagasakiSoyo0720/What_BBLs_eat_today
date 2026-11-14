import { describe, expect, it } from "vitest";

import { gridFromHtml } from "./htmlTable";

describe("gridFromHtml", () => {
  it("把 table 转成网格并解码实体", () => {
    const html = `
      <html><body>
        <table>
          <tr><th>节次</th><th>星期一</th><th>星期二</th></tr>
          <tr><td>1</td><td>高等数学A&amp;(上)</td><td></td></tr>
          <tr><td>2</td><td></td><td>大学物理</td></tr>
        </table>
      </body></html>`;
    const grid = gridFromHtml(html);
    expect(grid[0]).toEqual(["节次", "星期一", "星期二"]);
    expect(grid[1]).toEqual(["1", "高等数学A&(上)", ""]);
    expect(grid[2]?.[2]).toBe("大学物理");
  });

  it("rowspan/colspan 铺满，跨行课程不丢锚点", () => {
    const html = `
      <table>
        <tr><td rowspan="2">1</td><td colspan="2">高等数学A</td></tr>
        <tr><td>教师：邓镇国</td><td>地点：6B-302</td></tr>
      </table>`;
    const grid = gridFromHtml(html);
    expect(grid[0]?.[0]).toBe("1");
    expect(grid[1]?.[0]).toBe("1");
    expect(grid[0]?.[1]).toBe("高等数学A");
    expect(grid[0]?.[2]).toBe("高等数学A");
  });

  it("多个 table 时取含星期表头最多的那个", () => {
    const html = `
      <table><tr><td>导航</td></tr></table>
      <table>
        <tr><td>节次</td><td>星期一</td><td>星期二</td></tr>
        <tr><td>1</td><td>电路理论</td><td></td></tr>
      </table>`;
    const grid = gridFromHtml(html);
    expect(grid[0]?.[1]).toBe("星期一");
    expect(grid[1]?.[1]).toBe("电路理论");
  });

  it("没有 table 返回空网格", () => {
    expect(gridFromHtml("<p>没有表格</p>")).toEqual([]);
  });
});
