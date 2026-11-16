// 目录元数据单一来源（3.1 / 5.2）：导航、当前项判定、页面标题映射都读这一份。
// 九项顺序固定；第三方插件只能排在九项之后（由壳层追加）。

export interface DirectoryItem {
  id: string;
  label: string;
  description: string;
  path: string;
  order: number;
  owner: "core" | "plugin";
  pluginId?: string;
  activePaths?: string[];
  requiresAuth?: boolean;
}

export const DIRECTORY: ReadonlyArray<DirectoryItem> = [
  {
    id: "home",
    label: "回到首页",
    description: "",
    path: "/home",
    order: 1,
    owner: "core",
  },
  {
    id: "manual",
    label: "使用说明",
    description: "按条件查找对策与完整流程",
    path: "/manual",
    order: 2,
    owner: "core",
  },
  {
    id: "schedule",
    label: "课表视图",
    description: "按学期和周次查看一人或多人的课表",
    path: "/plugins/schedule-view",
    order: 3,
    owner: "plugin",
    pluginId: "schedule-view",
    requiresAuth: true,
  },
  {
    id: "import",
    label: "课表的导入、修改和记录",
    description: "导入本学期课表、覆盖修改与查看以往学期",
    path: "/plugins/course-import",
    order: 4,
    owner: "plugin",
    pluginId: "course-import",
    requiresAuth: true,
  },
  {
    id: "discussion",
    label: "感想留言",
    description: "查看和回复围绕一次课程发生的文字",
    path: "/plugins/discussion",
    order: 5,
    owner: "plugin",
    pluginId: "discussion",
    requiresAuth: true,
  },
  {
    id: "plugins",
    label: "插件管理",
    description: "查看插件版本、启停状态与安装包",
    path: "/plugins/onboarding-admin/plugins",
    order: 6,
    owner: "plugin",
    pluginId: "onboarding-admin",
  },
  {
    id: "settings",
    label: "登录、设置和账号管理",
    description: "登录、作息、连接与账号记录",
    path: "/settings",
    order: 7,
    owner: "core",
    activePaths: ["/login", "/plugins/schedule-view/time-config"],
  },
  {
    id: "about",
    label: "深入了解 WBET",
    description: "这个系统的定位、边界与数据去向",
    path: "/about",
    order: 8,
    owner: "core",
  },
  {
    id: "governance",
    label: "History of Democracy",
    description: "共同治理的提案、记名票与历史",
    path: "/plugins/onboarding-admin/governance",
    order: 9,
    owner: "plugin",
    pluginId: "onboarding-admin",
    requiresAuth: true,
  },
];

/** 已停用插件对应的目录项不显示；未知启用状态（启动早期）按全部显示处理。 */
export function visibleDirectory(enabledPlugins?: ReadonlySet<string>): DirectoryItem[] {
  return DIRECTORY.filter(
    (item) => item.owner === "core" || !item.pluginId || !enabledPlugins || enabledPlugins.has(item.pluginId),
  ).slice().sort((a, b) => a.order - b.order);
}

interface MatchCandidate {
  item: DirectoryItem;
  path: string;
}

/** 当前路径对应的目录项：取最长匹配，保证子路由（作息编辑器）只点亮归属项。 */
export function activeItem(path: string, items: ReadonlyArray<DirectoryItem> = DIRECTORY): DirectoryItem | null {
  const candidates: MatchCandidate[] = [];
  for (const item of items) {
    for (const p of [item.path, ...(item.activePaths ?? [])]) {
      const hit = p === "/home" ? path === "/home" : path === p || path.startsWith(`${p}/`);
      if (hit) candidates.push({ item, path: p });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.path.length - a.path.length);
  return candidates[0].item;
}

/** 页面标题映射：与目录同一份定义，不在各页另写一套名字。 */
export function pageTitleFor(path: string): string {
  const item = activeItem(path);
  return item ? item.label : "WBET";
}
