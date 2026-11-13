// 第二/三步的副作用壳：用 vendored pdfjs 在本机读取文本层。
// 安全边界：字节只在 webview 内存中；不调用任何主机 API/网络，不上传、不写日志、不落盘。
import type { PdfMeta, TextLayerInfo } from "../core/types";
import { PDF_LIMITS } from "../core/types";
import { classifyTextLayer } from "../core/validate";

/** vendored 产物 URL。集成时把 frontend/vendor/pdfjs 复制到 dist/vendor/pdfjs（见 README）。 */
export const PDFJS_VENDOR_BASE = "/vendor/pdfjs";

interface PdfjsTextItem {
  str?: string;
  hasEOL?: boolean;
}

interface PdfjsTextContent {
  items: PdfjsTextItem[];
}

interface PdfjsPage {
  getTextContent(): Promise<PdfjsTextContent>;
  cleanup?(): void;
}

interface PdfjsDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfjsPage>;
  destroy(): Promise<void>;
}

interface PdfjsModule {
  getDocument(options: Record<string, unknown>): { promise: Promise<PdfjsDocument> };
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

  let doc: PdfjsDocument;
  try {
    doc = await pdfjs.getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
    }).promise;
  } catch (error) {
    const wrapped = classifyOpenError(error);
    if (wrapped.code === "ENCRYPTED") {
      throw new PdfExtractionError("ENCRYPTED", wrapped.message);
    }
    throw wrapped;
  }

  const pageCount = doc.numPages;
  if (pageCount > PDF_LIMITS.maxPages) {
    await doc.destroy().catch(() => undefined);
    throw new PdfExtractionError(
      "PAGE_LIMIT",
      `PDF 共 ${pageCount} 页，超过上限 ${PDF_LIMITS.maxPages} 页。`,
    );
  }

  const pages: string[] = [];
  try {
    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
      }
      pages.push(text.trim());
      page.cleanup?.();
    }
  } catch (error) {
    throw new PdfExtractionError(
      "READ_FAILED",
      `读取文本层失败：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await doc.destroy().catch(() => undefined);
  }

  const pageTextLengths = pages.map((text) => text.length);
  const textLayer = classifyTextLayer(pageTextLengths);
  return {
    meta: { ...meta, pageCount, encrypted: false },
    text: pages.join("\n"),
    pageTextLengths,
    textLayer,
  };
}
