// XLSX（= ZIP + OOXML）读取（pure core）。
//
// 为什么自己写而不引依赖：前端运行时零依赖是当前事实（package.json 里只有构建期工具），
// 一个解压 + 正则剥标签的读取器约 200 行，换来的是"任何机器上都能装包即用"。
// 解压（inflate）本身需要平台 API，因此放在 shell 层；本模块只处理**已解压的字节与 XML**。
//
// 覆盖范围（够用就好，不做全格式）：
// - 单元格文本：sharedStrings / inlineStr / 公式结果 / 数字原样
// - 合并单元格：把左上角的值铺满整个区域（课表的节次列、星期列大量依赖这一点）
// - 只读第一个工作表；不处理样式、日期序列号、公式重算

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  /** 本地文件头之后的数据偏移（已按 local header 的 name/extra 长度换算）。 */
  dataOffset: number;
}

function u16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

/** 解析 ZIP 中央目录。找不到 EOCD 时返回空数组（调用方据此报"不是有效的 xlsx"）。 */
export function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  // EOCD 至少 22 字节，且可能带最多 65535 字节注释 → 从尾部向前找签名。
  let eocd = -1;
  const lowerBound = Math.max(0, bytes.length - 66000);
  for (let i = bytes.length - 22; i >= lowerBound; i -= 1) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const count = u16(bytes, eocd + 10);
  let offset = u32(bytes, eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== 0x02014b50) break;
    const method = u16(bytes, offset + 10);
    const compressedSize = u32(bytes, offset + 20);
    const uncompressedSize = u32(bytes, offset + 24);
    const nameLength = u16(bytes, offset + 28);
    const extraLength = u16(bytes, offset + 30);
    const commentLength = u16(bytes, offset + 32);
    const localOffset = u32(bytes, offset + 42);
    const name = new TextDecoder("utf-8").decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    );
    // 本地头的 name/extra 长度可能与中央目录不同，必须重新读。
    const localNameLength = u16(bytes, localOffset + 26);
    const localExtraLength = u16(bytes, localOffset + 28);
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      dataOffset: localOffset + 30 + localNameLength + localExtraLength,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** 取某个条目的原始（可能已压缩）字节。 */
export function entryRawBytes(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  return bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

/** `A1` / `AB12` → { row: 0 起, col: 0 起 }。 */
export function cellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]+)(\d+)$/.exec(ref.trim().toUpperCase());
  if (!m) return null;
  const letters = m[1] ?? "";
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(m[2]) - 1, col: col - 1 };
}

/** `sharedStrings.xml` → 字符串数组（下标即 cell 的 `<v>` 值）。 */
export function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const body = m[1] ?? "";
    // 富文本会有多个 <r><t>，全拼起来。
    const parts = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1] ?? "");
    out.push(decodeXmlEntities(parts.join("")));
  }
  return out;
}

function cellText(attrs: string, body: string, shared: readonly string[]): string {
  const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? "";
  if (type === "inlineStr") {
    const parts = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1] ?? "");
    return decodeXmlEntities(parts.join("")).trim();
  }
  const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
  if (v === "") return "";
  if (type === "s") {
    const index = Number(v);
    return Number.isFinite(index) ? (shared[index] ?? "").trim() : "";
  }
  return decodeXmlEntities(v).trim();
}

/**
 * `xl/worksheets/sheetN.xml` → 二维文本网格。
 * 合并单元格按左上角值铺满，保证"节次跨行"这类版式不会丢锚点。
 */
export function sheetXmlToGrid(xml: string, shared: readonly string[] = []): string[][] {
  const rows: string[][] = [];
  // 自闭合的 `<row r="2"/>` 先补成成对标签，否则行正则会把下一行的内容吞进来。
  const normalized = xml.replace(/<row\b([^>]*?)\/>/g, "<row$1></row>");
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(normalized)) !== null) {
    const rowAttrs = rowMatch[1] ?? "";
    const body = rowMatch[2] ?? "";
    const rowIndex = Number(/r="(\d+)"/.exec(rowAttrs)?.[1] ?? rows.length + 1) - 1;
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(body)) !== null) {
      const attrs = cellMatch[1] ?? "";
      const inner = cellMatch[2] ?? "";
      const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? "";
      const pos = ref === "" ? null : cellRef(ref);
      const col = pos?.col ?? cells.length;
      while (cells.length < col) cells.push("");
      cells[col] = cellText(attrs, inner, shared);
    }
    while (rows.length < rowIndex) rows.push([]);
    rows[rowIndex] = cells;
  }

  // 合并单元格：把左上角的值铺满区域。
  const mergeRe = /<mergeCell\b[^>]*ref="([^"]+)"[^>]*\/?>/g;
  let mergeMatch: RegExpExecArray | null;
  while ((mergeMatch = mergeRe.exec(xml)) !== null) {
    const ref = mergeMatch[1] ?? "";
    const [from, to] = ref.split(":");
    if (!from || !to) continue;
    const a = cellRef(from);
    const b = cellRef(to);
    if (!a || !b) continue;
    const value = rows[a.row]?.[a.col] ?? "";
    if (value === "") continue;
    for (let r = a.row; r <= b.row; r += 1) {
      while (rows.length <= r) rows.push([]);
      const row = rows[r]!;
      for (let c = a.col; c <= b.col; c += 1) {
        while (row.length <= c) row.push("");
        if (row[c] === "" || row[c] === undefined) row[c] = value;
      }
    }
  }

  return rows.filter((row) => row.some((cell) => (cell ?? "").trim() !== ""));
}

/** 从条目清单里挑出共享字符串与第一个工作表的路径。 */
export function pickXlsxParts(entries: readonly ZipEntry[]): {
  sharedPath: string | null;
  sheetPath: string | null;
} {
  const shared = entries.find((e) => e.name === "xl/sharedStrings.xml")?.name ?? null;
  const sheets = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => {
      const na = Number(/sheet(\d+)\.xml$/.exec(a.name)?.[1] ?? 0);
      const nb = Number(/sheet(\d+)\.xml$/.exec(b.name)?.[1] ?? 0);
      return na - nb;
    });
  return { sharedPath: shared, sheetPath: sheets[0]?.name ?? null };
}
