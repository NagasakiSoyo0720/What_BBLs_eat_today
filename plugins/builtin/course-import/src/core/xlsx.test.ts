import { describe, expect, it } from "vitest";

import {
  cellRef,
  entryRawBytes,
  parseSharedStrings,
  pickXlsxParts,
  readZipEntries,
  sheetXmlToGrid,
} from "./xlsx";

/** 造一个只含 stored（method=0）条目的最小 ZIP，用来测中央目录解析。 */
function buildZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.content);

    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // method = stored
    lv.setUint32(14, 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("readZipEntries", () => {
  it("读出条目名、压缩方式与数据偏移", () => {
    const zip = buildZip([
      { name: "xl/sharedStrings.xml", content: "<sst/>" },
      { name: "xl/worksheets/sheet1.xml", content: "<worksheet/>" },
    ]);
    const entries = readZipEntries(zip);
    expect(entries.map((e) => e.name)).toEqual([
      "xl/sharedStrings.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    expect(entries.every((e) => e.method === 0)).toBe(true);
    const text = new TextDecoder().decode(entryRawBytes(zip, entries[0]!));
    expect(text).toBe("<sst/>");
  });

  it("不是 ZIP 时返回空数组，不抛错", () => {
    expect(readZipEntries(new TextEncoder().encode("not a zip at all"))).toEqual([]);
  });
});

describe("cellRef", () => {
  it("把 A1 / AB12 转成零基行列", () => {
    expect(cellRef("A1")).toEqual({ row: 0, col: 0 });
    expect(cellRef("C2")).toEqual({ row: 1, col: 2 });
    expect(cellRef("AB12")).toEqual({ row: 11, col: 27 });
    expect(cellRef("??")).toBeNull();
  });
});

describe("parseSharedStrings", () => {
  it("普通字符串与富文本都拼出来", () => {
    const xml =
      "<sst><si><t>高等数学A</t></si><si><r><t>大学</t></r><r><t>物理</t></r></si></sst>";
    expect(parseSharedStrings(xml)).toEqual(["高等数学A", "大学物理"]);
  });
});

describe("sheetXmlToGrid", () => {
  const shared = ["高等数学A", "邓镇国", "6B-302"];

  it("读 sharedStrings / inlineStr / 数字，并保留列位置", () => {
    const xml = `
      <worksheet><sheetData>
        <row r="1">
          <c r="A1" t="s"><v>0</v></c>
          <c r="B1"><v>3</v></c>
          <c r="C1" t="inlineStr"><is><t>直接写</t></is></c>
        </row>
        <row r="2"><c r="B2" t="s"><v>1</v></c></row>
      </sheetData></worksheet>`;
    const grid = sheetXmlToGrid(xml, shared);
    expect(grid[0]).toEqual(["高等数学A", "3", "直接写"]);
    expect(grid[1]?.[0]).toBe("");
    expect(grid[1]?.[1]).toBe("邓镇国");
  });

  it("合并单元格把左上角的值铺满整个区域", () => {
    const xml = `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c></row>
        <row r="2"/>
        <row r="3"><c r="B3" t="s"><v>2</v></c></row>
      </sheetData>
      <mergeCells count="1"><mergeCell ref="A1:A3"/></mergeCells>
      </worksheet>`;
    const grid = sheetXmlToGrid(xml, shared);
    expect(grid[0]?.[0]).toBe("高等数学A");
    expect(grid[1]?.[0]).toBe("高等数学A");
    expect(grid[2]?.[0]).toBe("高等数学A");
    expect(grid[2]?.[1]).toBe("6B-302");
  });

  it("全空工作表返回空网格", () => {
    expect(sheetXmlToGrid("<worksheet><sheetData/></worksheet>", [])).toEqual([]);
  });
});

describe("pickXlsxParts", () => {
  it("挑出 sharedStrings 与编号最小的工作表", () => {
    const zip = buildZip([
      { name: "xl/worksheets/sheet2.xml", content: "" },
      { name: "xl/worksheets/sheet1.xml", content: "" },
      { name: "xl/sharedStrings.xml", content: "" },
    ]);
    expect(pickXlsxParts(readZipEntries(zip))).toEqual({
      sharedPath: "xl/sharedStrings.xml",
      sheetPath: "xl/worksheets/sheet1.xml",
    });
  });

  it("没有工作表时返回 null", () => {
    const zip = buildZip([{ name: "xl/sharedStrings.xml", content: "" }]);
    expect(pickXlsxParts(readZipEntries(zip)).sheetPath).toBeNull();
  });
});
