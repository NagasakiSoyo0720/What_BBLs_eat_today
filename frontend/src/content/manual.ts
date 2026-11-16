// 使用说明的静态内容（6.5）：按「条件 → 对策 → 页面指向」组织，不写逐点击教程。
// 文案纪律：不写句号，可以写完整句子；专有名词第一次出现要有中文解码。

export interface ManualLink {
  label: string;
  path: string;
}

export interface ManualEntry {
  condition: string;
  response: string;
  link?: ManualLink;
}

export interface ManualSection {
  id: string;
  title: string;
  entries: ManualEntry[];
}

export const MANUAL_SECTIONS: ReadonlyArray<ManualSection> = [
  {
    id: "manual-first",
    title: "第一次使用",
    entries: [
      {
        condition: "刚安装，还没有账号",
        response: "账号由管理员创建，自己不能注册；已有账号直接在登录页登录",
        link: { label: "登录、设置和账号管理", path: "/settings" },
      },
      {
        condition: "有账号，但还没导入过课表",
        response: "先在导入页确定学期，再从教务、手工或 PDF 取一份课表并上传",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
      {
        condition: "想按顺序走一遍完整流程",
        response: "首次使用向导会依次过服务器与登录、学期、课表来源和可选作息，只在手册这里提供入口",
        link: { label: "打开首次使用向导", path: "/plugins/onboarding-admin/wizard" },
      },
      {
        condition: "不确定自己该去哪一页",
        response: "用本页末尾的决策树，按当前处境找目标页面",
      },
    ],
  },
  {
    id: "manual-source",
    title: "课表来源与导入",
    entries: [
      {
        condition: "能打开教务系统的课表网页",
        response: "教务系统是推荐路径，可以本页取数，也可以整表复制后粘贴从教务复制的文本",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
      {
        condition: "只有纸质课表或截图",
        response: "用手工录入，一行一门课，按位置认字段，下方实时预览成表",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
      {
        condition: "只有 PDF 文件",
        response: "PDF 是备选路径，解析结果必须逐行校对，未映射的行可以就地修改",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
      {
        condition: "本机解析完成，但别人还看不到",
        response: "导入只发生在本地，上传之后才会同步到服务器并对他人可见",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
    ],
  },
  {
    id: "manual-term",
    title: "学期、覆盖与记录",
    entries: [
      {
        condition: "学期已经有课表，想改其中几门",
        response: "再次导入同一学期并上传就是修改，没有单独的编辑草稿入口",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
      {
        condition: "新建的学期与已有学期重名",
        response: "系统自动在名称后加 (1)…(N) 区分，不弹归并确认",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
      {
        condition: "想回看以往学期",
        response: "导入页的记录按学期列出，点查看会跳到课表视图的对应历史学期，只读且不参与多人选择",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "想把旧学期复制到新学期",
        response: "不提供这个动作，每学期课表都从来源重新取，避免留下已经过期的副本",
        link: { label: "课表的导入、修改和记录", path: "/plugins/course-import" },
      },
    ],
  },
  {
    id: "manual-axis",
    title: "作息、分钟刻度与节次刻度",
    entries: [
      {
        condition: "所选的人都有作息表",
        response: "课表按真实分钟排布，课程块的高度等于实际时长",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "所选的人里有人没有作息表",
        response: "整页改为节次轴，一节一个等高格，两种刻度不混用",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "自己的课表缺少作息",
        response: "去我的作息补一份，课表页只提供指向，不提供编辑控件",
        link: { label: "我的作息", path: "/plugins/schedule-view/time-config" },
      },
      {
        condition: "两节课首尾相接",
        response: "08:45 结束与 08:45 开始不算冲突，时间只比较区间是否真正重叠",
      },
      {
        condition: "某个格子里没有课",
        response: "表示那一节没有被赋课，不生成共同空闲清单，也不把空白读作空闲",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
    ],
  },
  {
    id: "manual-view",
    title: "查看一人或多人课表",
    entries: [
      {
        condition: "只想看自己的安排",
        response: "首次进入默认只选自己，之后会恢复上次的学期、周次和有序人组合",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "想和别人并排看",
        response: "打开选人面板，按选择顺序排成 1～6 条人带，序号固定在第几条",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "取消中间某个人",
        response: "后面的人序号前移，列序随之重排，不留空位",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "某人没有已发布课表",
        response: "仍然显示在面板里，但置灰并注明原因，不可选中",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "人带太窄，看不清课程名",
        response: "块内文字先隐去，只留色块；悬停或键盘焦点可以读课程浮层",
        link: { label: "课表视图", path: "/plugins/schedule-view" },
      },
      {
        condition: "只看一个人，想进入某次课程",
        response: "单人呈现时点课程块即可进入这次课程的感想留言；多人呈现时课程块不可点",
        link: { label: "感想留言", path: "/plugins/discussion" },
      },
    ],
  },
  {
    id: "manual-discussion",
    title: "感想、留言与课程变化",
    entries: [
      {
        condition: "想记录对一次课程的感想",
        response: "单人呈现时点自己的课程块，写下的感想与留言共用同一个锚点",
        link: { label: "感想留言", path: "/plugins/discussion" },
      },
      {
        condition: "想给别人留言",
        response: "进入该课程的感想留言，按现有权限写、改、删与回复，界面不替你猜权限",
        link: { label: "感想留言", path: "/plugins/discussion" },
      },
      {
        condition: "课程已被删除或转移",
        response: "索引里仍然看得到，标注原课程已删除或转移，并给出学期、周、星期、节次四项坐标",
        link: { label: "感想留言", path: "/plugins/discussion" },
      },
      {
        condition: "课程重新上传后坐标变了",
        response: "旧感想留在原来的锚点上，不自动迁移，也不会静默消失",
        link: { label: "感想留言", path: "/plugins/discussion" },
      },
    ],
  },
  {
    id: "manual-connection",
    title: "登录、连接与同步",
    entries: [
      {
        condition: "状态带显示未连接",
        response: "先确认网络与服务器地址，再看设置里的证书指纹是否与服务器一致",
        link: { label: "登录、设置和账号管理", path: "/settings" },
      },
      {
        condition: "要更换服务器",
        response: "在设置里填写地址与证书指纹，先探测握手成功再保存",
        link: { label: "登录、设置和账号管理", path: "/settings" },
      },
      {
        condition: "怀疑本机镜像已经不对",
        response: "清空镜像并重新同步会从游标 0 全量重拉，执行前会说明后果并要求核对",
        link: { label: "登录、设置和账号管理", path: "/settings" },
      },
      {
        condition: "当前没有网络",
        response: "可以查看已同步的内容；上传与写入需要重新连接后才可用",
      },
    ],
  },
  {
    id: "manual-plugin",
    title: "插件与系统包",
    entries: [
      {
        condition: "想停用某个插件",
        response: "在插件管理里停用，重启后对应目录项不再出现",
        link: { label: "插件管理", path: "/plugins/onboarding-admin/plugins" },
      },
      {
        condition: "要安装新的系统包",
        response: "先发起治理提案，通过后手动取包并重启，系统不自动部署",
        link: { label: "History of Democracy", path: "/plugins/onboarding-admin/governance" },
      },
      {
        condition: "某个插件加载失败",
        response: "目录底部会列出失败项与原因，先核对版本和依赖再重新启用",
        link: { label: "插件管理", path: "/plugins/onboarding-admin/plugins" },
      },
    ],
  },
  {
    id: "manual-governance",
    title: "共同治理",
    entries: [
      {
        condition: "想提议一次系统包变更",
        response: "在治理记录里发起提案，选择系统包后自动绑定文件名与 SHA-256",
        link: { label: "History of Democracy", path: "/plugins/onboarding-admin/governance" },
      },
      {
        condition: "想改自己投过的票",
        response: "记名票允许改票，改动会留在时间线里",
        link: { label: "History of Democracy", path: "/plugins/onboarding-admin/governance" },
      },
      {
        condition: "提案已经通过",
        response: "仍然需要手动取包与重启，通过不等于自动安装",
        link: { label: "History of Democracy", path: "/plugins/onboarding-admin/governance" },
      },
    ],
  },
];

export interface DecisionRow {
  condition: string;
  target: string;
  path: string;
}

export const DECISION_TREE: ReadonlyArray<DecisionRow> = [
  { condition: "还没有账号", target: "登录、设置和账号管理", path: "/settings" },
  { condition: "有账号，还没有课表", target: "课表的导入、修改和记录", path: "/plugins/course-import" },
  { condition: "已有课表，想看这一周", target: "课表视图", path: "/plugins/schedule-view" },
  { condition: "想和别人并排看", target: "课表视图的选人面板", path: "/plugins/schedule-view" },
  { condition: "想找以前学期的课", target: "课表的导入、修改和记录", path: "/plugins/course-import" },
  { condition: "想写或找感想", target: "感想留言", path: "/plugins/discussion" },
  { condition: "想改自己的作息", target: "我的作息", path: "/plugins/schedule-view/time-config" },
  { condition: "想看装了哪些插件", target: "插件管理", path: "/plugins/onboarding-admin/plugins" },
  { condition: "想了解系统边界", target: "深入了解 WBET", path: "/about" },
  { condition: "想参与系统包治理", target: "History of Democracy", path: "/plugins/onboarding-admin/governance" },
];
