// 时间格式化（§6.5：服务器存 UTC，前端按用户时区展示，缺省 Asia/Shanghai）。
// 纯函数：时区与时间戳均由调用方注入，本模块不取当前时间。

export const DEFAULT_TIME_ZONE = "Asia/Shanghai";

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function partsInZone(date: Date, timeZone: string): Record<string, string> | null {
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      hourCycle: "h23",
    });
    const parts: Record<string, string> = {};
    for (const p of formatter.formatToParts(date)) {
      if (p.type !== "literal") parts[p.type] = p.value;
    }
    return parts;
  } catch {
    return null;
  }
}

/**
 * ISO 8601 UTC 文本 -> "YYYY-MM-DD HH:mm"（用户时区）。
 * 非法输入返回 "—"；非法时区回退到缺省 Asia/Shanghai。
 */
export function formatTimestamp(
  iso: string | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const zone = timeZone && timeZone.length > 0 ? timeZone : DEFAULT_TIME_ZONE;
  const parts = partsInZone(date, zone);
  if (parts === null) {
    return zone === DEFAULT_TIME_ZONE ? "—" : formatTimestamp(iso, DEFAULT_TIME_ZONE);
  }
  const year = parts["year"] ?? "1970";
  const month = parts["month"] ?? "01";
  const day = parts["day"] ?? "01";
  const hour = pad(Number(parts["hour"] ?? "0"));
  const minute = parts["minute"] ?? "00";
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

/** 界面头部使用的日期展示（YYYY-MM-DD 原样）。 */
export function formatEntryDate(entryDate: string | null | undefined): string {
  return entryDate && entryDate.length > 0 ? entryDate : "—";
}
