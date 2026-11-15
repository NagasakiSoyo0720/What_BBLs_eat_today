// 抓取结果的节次结构识别：只读结构（节数/分段），不读也不生成钟点。
import { describe, expect, it } from "vitest";

import { describePeriodStructure, inferPeriodStructure } from "./periodStructure";

const ZF_HTML = `
<table>
  <tr><td><span class="time">时间段</span></td><td><span class="time">节次</span></td><td><span class="time">星期一</span></td></tr>
  <tr><td rowspan="4"><span class="time">上午</span></td><td><span class="festival">1</span></td><td></td></tr>
  <tr><td><span class="festival">2</span></td><td></td></tr>
  <tr><td><span class="festival">3</span></td><td></td></tr>
  <tr><td><span class="festival">4</span></td><td></td></tr>
  <tr><td rowspan="4"><span class="time">下午</span></td><td><span class="festival">5</span></td><td></td></tr>
  <tr><td><span class="festival">6</span></td><td></td></tr>
  <tr><td><span class="festival">7</span></td><td></td></tr>
  <tr><td><span class="festival">8</span></td><td></td></tr>
  <tr><td rowspan="3"><span class="time">晚上</span></td><td><span class="festival">9</span></td><td></td></tr>
  <tr><td><span class="festival">10</span></td><td></td></tr>
  <tr><td><span class="festival">11</span></td><td></td></tr>
</table>`;

describe("inferPeriodStructure", () => {
  it("识别上午/下午/晚上分段与每天节数", () => {
    const structure = inferPeriodStructure(ZF_HTML);
    expect(structure).not.toBeNull();
    expect(structure!.maxSlot).toBe(11);
    expect(structure!.segments).toEqual([
      { label: "上午", startSlot: 1, endSlot: 4 },
      { label: "下午", startSlot: 5, endSlot: 8 },
      { label: "晚上", startSlot: 9, endSlot: 11 },
    ]);
    expect(describePeriodStructure(structure!)).toBe("每天 11 节（上午 4、下午 4、晚上 3）");
  });

  it("没有分段标签时只按节次号给出总数", () => {
    const html = `<table><tr><td><span class="festival">1</span></td></tr><tr><td><span class="festival">8</span></td></tr></table>`;
    const structure = inferPeriodStructure(html);
    expect(structure).toEqual({ maxSlot: 8, segments: [] });
    expect(describePeriodStructure(structure!)).toBe("每天 8 节");
  });

  it("空页面或没有节次信息时返回 null", () => {
    expect(inferPeriodStructure("")).toBeNull();
    expect(inferPeriodStructure("<table><tr><td>课程</td></tr></table>")).toBeNull();
  });
});
