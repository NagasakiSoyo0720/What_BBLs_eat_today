// 非 PDF 课表文件的读取（shell 层：只在需要平台能力时出现）。
//
// 分派规则：扩展名 + 内容嗅探。所有产物都是 `string[][]`，
// 之后统一交给 core/grid.ts 换算成课程行——PDF 之外的四条路共用同一套判定。
//
// 边界：文件只在本机内存里读，不写盘、不上传（§6.3 同一原则）。

import { gridFromDelimited } from "../core/grid";
import { gridFromHtml } from "../core/htmlTable";
import {
  entryRawBytes,
  parseSharedStrings,
  pickXlsxParts,
  readZipEntries,
  sheetXmlToGrid,
  type ZipEntry,
} from "../core/xlsx";

export class TableFileError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type TableKind = "csv" | "html" | "xlsx";

export function kindOf(name: string): TableKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".tsv") || lower.endsWith(".txt")) return "csv";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".xlsx")) return "xlsx";
  return null;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new TableFileError(
      "NO_INFLATE",
      "当前运行环境不支持解压（DecompressionStream 缺失），无法读取 .xlsx。请在教务页面改导出 CSV，或直接复制表格粘贴。",
    );
  }
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(new Uint8Array(data));
  await writer.close();
  const buffer = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buffer);
}

async function entryText(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const raw = entryRawBytes(bytes, entry);
  if (entry.method === 0) return new TextDecoder("utf-8").decode(raw);
  if (entry.method !== 8) {
    throw new TableFileError(
      "UNSUPPORTED_COMPRESSION",
      `xlsx 内部条目用了不支持的压缩方式（method=${entry.method}），无法解压。`,
    );
  }
  const inflated = await inflateRaw(raw);
  return new TextDecoder("utf-8").decode(inflated);
}

/** xlsx（ZIP + OOXML）→ 网格。 */
async function gridFromXlsx(bytes: Uint8Array): Promise<string[][]> {
  const entries = readZipEntries(bytes);
  if (entries.length === 0) {
    throw new TableFileError(
      "NOT_XLSX",
      "这个文件不是有效的 .xlsx（没找到 ZIP 目录）。如果是旧版 .xls，请在 Excel/WPS 里另存为 .xlsx 或 CSV。",
    );
  }
  const { sharedPath, sheetPath } = pickXlsxParts(entries);
  if (!sheetPath) {
    throw new TableFileError("NO_SHEET", "这个 xlsx 里没有找到工作表（xl/worksheets/sheetN.xml）。");
  }
  const sharedEntry = sharedPath ? entries.find((e) => e.name === sharedPath) : undefined;
  const shared = sharedEntry ? parseSharedStrings(await entryText(bytes, sharedEntry)) : [];
  const sheetEntry = entries.find((e) => e.name === sheetPath);
  if (!sheetEntry) throw new TableFileError("NO_SHEET", "工作表条目读取失败。");
  return sheetXmlToGrid(await entryText(bytes, sheetEntry), shared);
}

/** 按扩展名分派字节 → 网格（File 与「下载目录回收」两条入口共用）。 */
export async function gridFromBytes(name: string, bytes: Uint8Array): Promise<string[][]> {
  const kind = kindOf(name);
  if (kind === null) {
    throw new TableFileError(
      "UNSUPPORTED_TYPE",
      "不支持的文件类型。可导入：.pdf / .xlsx / .csv / .tsv / .txt / .html。",
    );
  }
  if (kind === "csv") return gridFromDelimited(new TextDecoder("utf-8").decode(bytes));
  if (kind === "html") return gridFromHtml(new TextDecoder("utf-8").decode(bytes));
  return gridFromXlsx(bytes);
}

/** 统一入口：按扩展名分派，返回网格。 */
export async function readTableFile(file: File): Promise<string[][]> {
  return gridFromBytes(file.name, new Uint8Array(await file.arrayBuffer()));
}
