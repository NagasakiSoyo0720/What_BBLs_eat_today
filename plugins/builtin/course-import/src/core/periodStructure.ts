// 从抓取页面推断节次结构：每天多少节、上午/下午/晚上各几节。
// 只描述结构，不含钟点——作息时间是另一件事，必须由用户另行提供（节次与作息解耦）。

export interface PeriodSegment {
  label: string;
  startSlot: number;
  endSlot: number;
}

export interface PeriodStructure {
  /** 全周最大节次（每天行数）。 */
  maxSlot: number;
  segments: PeriodSegment[];
}

/** 正方等教务页：`<td rowspan="4"><span class="time">上午</span></td>` + 节次号 `<span class="festival">1</span>`。 */
export function inferPeriodStructure(html: string): PeriodStructure | null {
  if (!html || html.trim() === "") return null;

  const segments: PeriodSegment[] = [];
  const segmentRe =
    /<td[^>]*rowspan="(\d+)"[^>]*>\s*<span[^>]*class="[^"]*time[^"]*"[^>]*>\s*(上午|下午|晚上)\s*<\/span>/g;
  let cursor = 1;
  for (const match of html.matchAll(segmentRe)) {
    const span = Number(match[1]);
    if (!Number.isInteger(span) || span <= 0) continue;
    segments.push({ label: match[2], startSlot: cursor, endSlot: cursor + span - 1 });
    cursor += span;
  }

  const festivalNumbers = [...html.matchAll(
    /<span[^>]*class="[^"]*festival[^"]*"[^>]*>\s*(\d+)\s*<\/span>/g,
  )]
    .map((match) => Number(match[1]))
    .filter((n) => Number.isFinite(n) && n > 0);

  const segmentMax = segments.length > 0 ? segments[segments.length - 1].endSlot : 0;
  const maxSlot = festivalNumbers.length > 0 ? Math.max(...festivalNumbers) : segmentMax;
  if (maxSlot < 1) return null;
  return { maxSlot, segments };
}

/** 面向界面的一句话：每天 11 节（上午 4、下午 4、晚上 3）。 */
export function describePeriodStructure(structure: PeriodStructure): string {
  const parts = structure.segments.map((seg) => `${seg.label} ${seg.endSlot - seg.startSlot + 1}`);
  return parts.length > 0
    ? `每天 ${structure.maxSlot} 节（${parts.join("、")}）`
    : `每天 ${structure.maxSlot} 节`;
}
