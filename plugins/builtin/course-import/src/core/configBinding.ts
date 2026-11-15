// 作息绑定决策（pure core，SPEC-3.2 §6.3 / ADR-14 / U2.6）。
//
// 两条硬规则：
// 1. **不默认绑定第一份配置**：没选过就保持 `null`（不提供作息，按节次发布与比对）；
// 2. **不静默解绑**：节次超出作息覆盖时只给两个明确选项，绝不自动改绑定。

export interface ConfigRef {
  id: string;
  name: string;
}

/**
 * 进入导入页时解析当前应绑定的配置：
 * 只有「用户之前显式选过且该配置仍存在」才沿用；否则返回 null。
 */
export function resolveSelectedConfigId(
  configs: readonly ConfigRef[],
  savedId: string | null | undefined,
): string | null {
  if (!savedId) return null;
  return configs.some((c) => c.id === savedId) ? savedId : null;
}

/** 缺钟点时给用户的两条明确路径；文案里必须包含"不关联作息"与"补齐作息"。 */
export function describeCoverageChoices(
  missingLabels: readonly string[],
  configName: string,
): string {
  const shown = missingLabels.slice(0, 6).join("、");
  const suffix = missingLabels.length > 6 ? ` 等 ${missingLabels.length} 处` : "";
  return (
    `导入的节次（${shown}${suffix}）不在当前作息「${configName || "已选配置"}」的覆盖范围内。` +
    "请二选一：① 保留课程节次并不关联作息（把「时间配置」改为「不提供作息」）；" +
    "② 到课表视图「作息时间」补齐这些节次后再回来重选。程序不会自动解绑。"
  );
}
