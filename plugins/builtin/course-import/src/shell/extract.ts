// 第二/三步的副作用壳：用 vendored pdfjs 在本机读取文本层。
// 安全边界：字节只在 webview 内存中；不调用任何主机 API/网络，不上传、不写日志、不落盘。
import type { LayoutItem, PageLayout } from "../core/layout";
import type { PdfMeta, TextLayerInfo } from "../core/types";
import { PDF_LIMITS } from "../core/types";
import { classifyTextLayer } from "../core/validate";

/** vendored 产物 URL。集成时把 frontend/vendor/pdfjs 复制到 dist/vendor/pdfjs（见 README）。 */
export const PDFJS_VENDOR_BASE = "/vendor/pdfjs";

interface PdfjsTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

interface PdfjsTextContent {
  items: PdfjsTextItem[];
}

interface PdfjsViewport {
  width: number;
  height: number;
  /** pdfjs 提供：把 PDF 用户坐标换算到视口坐标（原点左上）。 */
  convertToViewportPoint?(x: number, y: number): number[];
}

interface PdfjsPage {
  getTextContent(): Promise<PdfjsTextContent>;
  getViewport?(params: { scale: number }): PdfjsViewport;
  cleanup?(): void;
}

interface PdfjsDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfjsPage>;
  /** pdfjs-dist 6.x 已移除；仅为兼容旧版保留可选探测。 */
  destroy?(): Promise<void>;
}

interface PdfjsLoadingTask {
  promise: Promise<PdfjsDocument>;
  /** 销毁入口（pdfjs-dist 6.x 唯一有效的 destroy）。 */
  destroy?(): Promise<void>;
}

interface PdfjsModule {
  getDocument(options: Record<string, unknown>): PdfjsLoadingTask;
  GlobalWorkerOptions: { workerSrc: string };
}

export type ExtractionErrorCode =
  | "PDFJS_LOAD_FAILED"
  | "ENCRYPTED"
  | "CORRUPTED"
  | "PAGE_LIMIT"
  | "READ_FAILED";

export class PdfExtractionError extends Error {
  readonly code: ExtractionErrorCode;

  constructor(code: ExtractionErrorCode, message: string) {
    super(message);
    this.name = "PdfExtractionError";
    this.code = code;
  }
}

let cachedPdfjs: Promise<PdfjsModule> | null = null;

/**
 * 动态 import vendored 模块（变量 URL，构建器不打包）。
 * 失败时清空缓存，允许用户重试或转手工录入。
 */
export function loadPdfjs(base = PDFJS_VENDOR_BASE): Promise<PdfjsModule> {
  if (!cachedPdfjs) {
    cachedPdfjs = (async () => {
      const moduleUrl = `${base}/pdf.min.mjs`;
      const mod = (await import(/* @vite-ignore */ moduleUrl)) as PdfjsModule;
      mod.GlobalWorkerOptions.workerSrc = `${base}/pdf.worker.min.mjs`;
      return mod;
    })().catch((error: unknown) => {
      cachedPdfjs = null;
      throw new PdfExtractionError(
        "PDFJS_LOAD_FAILED",
        `无法加载本机 PDF 解析模块（${String(error)}）。请确认 vendored 文件已随应用分发。`,
      );
    });
  }
  return cachedPdfjs;
}

/** 前 5 个字节的 ASCII 文本，用于 %PDF 签名校验。 */
export function signatureOf(bytes: Uint8Array): string {
  const limit = Math.min(8, bytes.length);
  let text = "";
  for (let i = 0; i < limit; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

export interface ExtractionOutput {
  meta: PdfMeta;
  text: string;
  pageTextLengths: number[];
  textLayer: TextLayerInfo;
  /** 带坐标的文本项（视口坐标系，top 自页面顶部向下）。用于表格结构重建。 */
  layouts: PageLayout[];
}

function classifyOpenError(error: unknown): PdfExtractionError {
  const name = typeof error === "object" && error !== null ? String((error as { name?: unknown }).name ?? "") : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "PasswordException" || /password/i.test(message)) {
    return new PdfExtractionError(
      "ENCRYPTED",
      "该 PDF 已加密，需要密码才能读取；请先解除加密后重试。",
    );
  }
  return new PdfExtractionError(
    "CORRUPTED",
    `PDF 无法打开，文件可能已损坏：${message}`,
  );
}

/**
 * 释放 PDF 文档。
 * pdfjs-dist 6.x 的 PDFDocumentProxy 不再提供 destroy()，只有 loadingTask.destroy()；
 * 旧版反之。两个入口都做函数存在性检查，且收尾失败不得吞掉已成功读出的文本。
 */
async function releaseDocument(
  task: PdfjsLoadingTask | null,
  doc: PdfjsDocument | null,
): Promise<void> {
  try {
    if (task && typeof task.destroy === "function") {
      await task.destroy();
      return;
    }
  } catch {
    // 收尾失败不影响结果，继续尝试旧版入口。
  }
  try {
    const legacy = doc?.destroy;
    if (typeof legacy === "function") await legacy.call(doc);
  } catch {
    // 同上：解析结果已读到，不在收尾阶段改判失败。
  }
}

/**
 * 把 pdfjs 文本项换算成视口坐标（原点左上）。
 * 旋转页（如 90° 横版课表）必须走 convertToViewportPoint，直接读 transform 会把 x/y 弄反；
 * 该方法缺失时退回手工翻转，至少保证未旋转页正确。
 */
function placeItem(item: PdfjsTextItem, viewport: PdfjsViewport | undefined): LayoutItem | null {
  const str = item.str ?? "";
  if (str.trim() === "") return null;
  if (!viewport || !item.transform || item.transform.length < 6) return null;
  const x = item.transform[4];
  const y = item.transform[5];
  const height = typeof item.height === "number" && item.height > 0 ? item.height : 10;
  const width =
    typeof item.width === "number" && item.width > 0 ? item.width : str.length * height * 0.5;
  const point = viewport.convertToViewportPoint?.(x, y);
  const left = point ? point[0] : x;
  const top = point ? point[1] - height : viewport.height - y - height;
  return { str, left, top, width, height };
}

/**
 * 读取 PDF 页数与文本层。页数上限在打开后再次检查。
 * 调用方负责先做 validatePdfMeta 浅校验，并在 textLayer.hasTextLayer=false 时转手工录入。
 */
export async function extractPdf(file: File, bytes: Uint8Array): Promise<ExtractionOutput> {
  const pdfjs = await loadPdfjs();
  const meta: PdfMeta = {
    fileName: file.name,
    mimeType: file.type,
    byteLength: bytes.byteLength,
    signature: signatureOf(bytes),
    pageCount: null,
    encrypted: false,
  };

  let task: PdfjsLoadingTask | null = null;
  let doc: PdfjsDocument;
  try {
    task = pdfjs.getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      // 中文教务 PDF 多为 Type0 + UniGB-UCS2-H/UTF16-H 预定义 CMap；
      // 不提供 cMapUrl 时 pdfjs 解不出任何字符（文本层为空），必须随包分发 cmaps。
      cMapUrl: `${PDFJS_VENDOR_BASE}/cmaps/`,
      cMapPacked: true,
    });
    doc = await task.promise;
  } catch (error) {
    const wrapped = classifyOpenError(error);
    // getDocument 已创建 loadingTask 但 promise 拒绝时，仍需销毁，避免 worker 泄漏。
    try {
      await task?.destroy?.();
    } catch {
      // 收尾失败不改变错误判定。
    }
    if (wrapped.code === "ENCRYPTED") {
      throw new PdfExtractionError("ENCRYPTED", wrapped.message);
    }
    throw wrapped;
  }

  const pageCount = doc.numPages;
  if (pageCount > PDF_LIMITS.maxPages) {
    await releaseDocument(task, doc);
    throw new PdfExtractionError(
      "PAGE_LIMIT",
      `PDF 共 ${pageCount} 页，超过上限 ${PDF_LIMITS.maxPages} 页。`,
    );
  }

  const pages: string[] = [];
  const layouts: PageLayout[] = [];
  try {
    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      const viewport = page.getViewport?.({ scale: 1 });
      const items: LayoutItem[] = [];
      let text = "";
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
        const placed = placeItem(item, viewport);
        if (placed) items.push(placed);
      }
      pages.push(text.trim());
      if (viewport) {
        layouts.push({ pageNo, width: viewport.width, height: viewport.height, items });
      }
      page.cleanup?.();
    }
  } catch (error) {
    throw new PdfExtractionError(
      "READ_FAILED",
      `读取文本层失败：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await releaseDocument(task, doc);
  }

  const pageTextLengths = pages.map((text) => text.length);
  const textLayer = classifyTextLayer(pageTextLengths);
  return {
    meta: { ...meta, pageCount, encrypted: false },
    text: pages.join("\n"),
    pageTextLengths,
    textLayer,
    layouts,
  };
}
