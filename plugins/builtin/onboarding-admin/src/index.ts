// 引导与管理插件（spec §6.1）：effect shell。
// 只做三件事：调主机 API 取数 → 调 pure core 算结果 → 渲染。
// 全部业务规则位于 ./core/*；本文件不写规则。

import { registerPlugin, type PluginContext } from "../../../../frontend/src/registry";
import { classifyError, probeFailure } from "../../../../frontend/src/errors";
import { parseWriteResult, reasonText, type WriteResultLike } from "./core/api";
import {
  accountRows,
  buildHandoffText,
  formatTimestamp,
  guardAdminChange,
  isAdmin,
  sessionName,
  toLoginEvents,
  toUserRows,
  validateCreateUser,
} from "./core/admin";
import {
  buildProposalPayload,
  buildProposalView,
  findApprovedProposal,
  sortProposals,
  statusLabel,
  toElectorate,
  toProposals,
  toVoteEvents,
  toVotes,
  validateProposalForm,
  ballotLabel,
  type Ballot,
  type Proposal,
  type ProposalStatus,
} from "./core/governance";
import {
  contentDigestInput,
  entryPayload,
  groupPlugins,
  managementAvailability,
  officialNotice,
  preflightPackage,
  readZipDirectory,
  rollbackNotice,
  toHex,
  toPluginRecords,
  trustStatement,
  type ContentPart,
  type PreflightResult,
  type ZipEntry,
} from "./core/pkg";
import * as wizard from "./core/wizard";

const PLUGIN_ID = "onboarding-admin";
const BASE = "/plugins/onboarding-admin";
/** 内核版本目前未由 platform.capabilities 暴露；与 core::version::KERNEL_VERSION 对齐。 */
const KERNEL_VERSION = "3.0.0";
const ACCEPTED_DEV_GUIDE = ["DEV-GUIDE-3.0"];
const ACCEPTED_PLUGIN_GUIDE = ["PLUGIN-GUIDE-3.0"];

type Ctx = PluginContext;
type Surface = ReturnType<PluginContext["createSurface"]>;
type Tone = "neutral" | "info" | "success" | "warning" | "danger";

registerPlugin({
  pluginId: PLUGIN_ID,
  register(ctx: PluginContext): void {
    ctx.registerNav({ label: "引导与管理", path: BASE });
    // 插件管理原本只经「引导与管理」首页的卡片到达，是二级入口；
    // 用户要求放到左侧功能栏，故单独注册一条直达项（同路径，导航取最长前缀高亮）。
    ctx.registerNav({ label: "插件管理", path: BASE + "/plugins" });
    ctx.registerRoute(BASE, (hostEl, params) => showPage(ctx, hostEl, params.rest ?? "/"));
  },
});

async function showPage(ctx: Ctx, hostEl: HTMLElement, rest: string): Promise<void> {
  const surface = ctx.createSurface(hostEl);
  injectStyles(surface);
  const root = surface.root;
  const path = (rest.split("?")[0] || "/").replace(/\/+$/, "") || "/";
  try {
    switch (path) {
      case "/":
        return await renderHub(ctx, root);
      case "/wizard":
        return await renderWizard(ctx, root);
      case "/admin":
      case "/logins":
        // redesign：账号管理与登录记录并入「登录、设置和账号管理」。
        ctx.navigate("/settings");
        return;
      case "/governance":
        return await renderGovernance(ctx, root);
      case "/installer":
        return await renderInstaller(ctx, root);
      case "/plugins":
        return await renderPluginManager(ctx, root);
      default:
        ctx.states.renderError(root, {
          what: "页面不存在",
          why: `「引导与管理」没有子路径 ${path}`,
          action: "返回引导与管理",
          onAction: () => ctx.navigate(BASE),
        });
    }
  } catch (e) {
    ctx.states.renderError(root, {
      what: "页面加载失败",
      why: errText(e),
      action: "返回引导与管理",
      onAction: () => ctx.navigate(BASE),
    });
  }
}

// ---------------------------------------------------------------------------
// 首页
// ---------------------------------------------------------------------------

const HUB_LINKS: Array<[string, string, string]> = [
  [BASE + "/wizard", "首次使用向导", "五步：服务器与登录 → 学期 → 课表来源 → 节次时间（可选）→ 完成。"],
  [BASE + "/admin", "账号管理", "管理员建号、启用/停用、角色调整、吊销会话；最后管理员受保护。"],
  [BASE + "/logins", "我的登录记录", "最近 20 次登录的时间与来源 IP，仅本人可见。"],
  [BASE + "/governance", "治理记录", "提案、选民快照、记名票与改票留痕、本地计票重算。"],
  [BASE + "/installer", "包安装器", "客户端预校验 .schedpkg、展示信任声明、安装。"],
  [BASE + "/plugins", "插件管理", "全部插件与多版本、当前启用版本；可启用/停用/切换/删除/卸载。"],
];

async function renderHub(ctx: Ctx, root: HTMLElement): Promise<void> {
  ctx.states.renderLoading(root);
  const [cfg, user] = await Promise.all([ctx.host.configGet(), ctx.host.sessionCurrent()]);
  root.replaceChildren();
  add(root, pageHead("引导与管理", "首次使用向导、账号管理、治理记录、包安装与插件版本。"));
  if (!cfg.serverUrl) {
    add(root, notice("尚未配置服务器地址：请在第 1 步填写服务器地址并登录。", "warning"));
  }
  add(
    root,
    defList([
      ["服务器", cfg.serverUrl || "未配置"],
      ["证书指纹", cfg.certFingerprint ? wizard.formatFingerprint(cfg.certFingerprint) : "未配置"],
      ["数据目录", cfg.dataDir || "未知"],
      ["当前用户", user ? `${sessionName(user)}（${isAdmin(user) ? "管理员" : "普通用户"}）` : "未登录"],
    ]),
  );
  const toolbar = node("div", "toolbar");
  add(toolbar, button("开始向导", () => ctx.navigate(`${BASE}/wizard`)));
  add(root, toolbar);
  const links = node("div", "links");
  for (const [path, title, desc] of HUB_LINKS) {
    const a = document.createElement("a");
    a.href = `#${path}`;
    a.className = "link-card";
    add(a, node("span", "link-title", title), node("span", "link-desc", desc));
    links.appendChild(a);
  }
  add(root, links);
}

// ---------------------------------------------------------------------------
// 首次使用向导
// ---------------------------------------------------------------------------

async function renderWizard(ctx: Ctx, root: HTMLElement): Promise<void> {
  ctx.states.renderLoading(root, "加载向导");
  const [cfg, session] = await Promise.all([ctx.host.configGet(), ctx.host.sessionCurrent()]);
  let current = { ...cfg };
  let loggedIn = session !== null;
  const stored = await ctx.host.dataStoreGet(PLUGIN_ID, "wizard");
  let state = wizard.decodeWizardState(stored);
  let issues: wizard.Issue[] = [];
  /** A-3：机器串收进 detail，折叠在「技术细节」里，不当主文案。 */
  let flash: { text: string; tone: Tone; detail?: string } | null = null;
  /** 已提交后又在「学期 / 节次」步改过输入：完成页需按版本更新而非重复新建。 */
  let dirtySinceCommit = false;

  const persist = async (): Promise<void> => {
    // 固定密码不落盘（§7.7）；进度仅保存非秘密字段。
    // 私有存储不可用时只失去断点续填能力，不阻塞向导（§8.3 降级）。
    const safe = { ...state, server: { ...state.server, password: "" } };
    try {
      await ctx.host.dataStoreSet(PLUGIN_ID, "wizard", safe);
    } catch {
      flash = { text: "向导进度未能保存（插件私有存储不可用），本次仍可继续。", tone: "warning" };
    }
  };
  const setStep = async (step: wizard.StepId): Promise<void> => {
    state = { ...state, step };
    issues = [];
    await persist();
    draw();
  };

  const draw = (): void => {
    root.replaceChildren();
    add(root, pageHead("首次使用向导", "顺序固定、每步可返回；先选课表来源，作息按需配置。完成后创建学期草稿并进入所选插件。"));
    const steps = node("ol", "steps");
    for (const s of wizard.STEP_ORDER) {
      const li = node("li", "", wizard.STEP_LABELS[s]);
      if (s === state.step) li.setAttribute("aria-current", "step");
      steps.appendChild(li);
    }
    add(root, steps);
    add(root, flashBlock(flash));
    add(root, issuesBlock(issues));
    switch (state.step) {
      case "server":
        drawServerStep();
        break;
      case "semester":
        drawSemesterStep();
        break;
      case "periods":
        drawPeriodsStep();
        break;
      case "source":
        drawSourceStep();
        break;
      case "done":
        drawDoneStep();
        break;
    }
    const nav = node("div", "toolbar");
    if (wizard.canGoBack(state.step)) {
      add(nav, button("上一步", () => void setStep(wizard.prevStep(state.step)), { secondary: true }));
    }
    add(nav, button("取消", () => ctx.navigate(BASE), { secondary: true }));
    add(root, nav);
  };

  const drawServerStep = (): void => {
    const card = node("section", "card");
    add(card, node("h2", "", "1 服务器与登录"));
    add(card, node("p", "muted", "证书指纹由安装包内置；请向服务器管理员核对，指纹变化必须显式确认。"));
    add(
      card,
      notice(
        "新用户名会自动占坑登录：服务器最多 6 个账号（含管理员与已停用账号）。名额已满时已有账号仍可登录，新用户名会被拒绝。",
        "info",
      ),
    );
    add(
      card,
      defList([
        ["当前服务器", current.serverUrl || "未配置"],
        ["当前证书指纹", current.certFingerprint ? wizard.formatFingerprint(current.certFingerprint) : "未配置"],
        ["登录状态", loggedIn ? "已登录" : "未登录"],
      ]),
    );
    if (wizard.isPlaceholderFingerprint(current.certFingerprint)) {
      add(card, notice("当前为安装包内置占位指纹（全零），尚未与服务器建立信任。", "warning"));
    }
    const url = textInput("url", state.server.serverUrl, "wiz-url");
    url.placeholder = "https://10.0.0.5:8443";
    const username = textInput("text", state.server.username, "wiz-user");
    const password = textInput("password", state.server.password, "wiz-pass");
    password.autocomplete = "current-password";
    const fingerprint = textInput("text", state.server.fingerprint, "wiz-fp");
    fingerprint.placeholder = "服务器证书 SHA-256，可空（沿用当前）";
    const confirm = checkbox("wiz-fp-confirm", "我已在指纹不一致时向管理员核对，并确认变更", state.server.fingerprintConfirmed);
    const submit = button("保存并登录", () => void saveServer());
    const submitBar = node("div", "toolbar");
    add(submitBar, submit);
    add(
      card,
      field("服务器地址", url),
      field("用户名", username),
      field("固定密码", password),
      field("证书指纹", fingerprint),
      confirm.wrap,
      submitBar,
    );
    add(root, card);

    async function saveServer(): Promise<void> {
      const input: wizard.ServerInput = {
        serverUrl: url.value,
        username: username.value,
        password: password.value,
        fingerprint: fingerprint.value,
        fingerprintConfirmed: confirm.box.checked,
      };
      const v = wizard.validateServerStep(input, current.certFingerprint);
      if (!v.ok) {
        issues = v.issues;
        flash = { text: wizard.fingerprintHint(v.verdict), tone: v.verdict === "mismatch" ? "danger" : "warning" };
        state = { ...state, server: input };
        draw();
        return;
      }
      const previous = current.serverUrl || "未配置";
      // A-2：先握手再报成功。configSet 内部顺序是「探测 → 落盘 → 重绑」，
      // 探测失败不写配置，因此界面可以直接说"仍使用原地址"，不会出现假成功。
      let probe: Awaited<ReturnType<Ctx["host"]["configSet"]>>;
      try {
        probe = await ctx.host.configSet(v.normalizedUrl, v.nextFingerprint, input.fingerprintConfirmed);
      } catch (e) {
        const h = classifyError(e);
        flash = { text: `${h.title}。${h.next}`, tone: "danger", detail: h.raw };
        state = { ...state, server: input };
        draw();
        return;
      }
      if (!probe.ok) {
        const h = probeFailure(probe);
        flash = {
          text: `${h.title}。新地址未保存，仍在使用「${previous}」。${h.next}`,
          tone: "danger",
          detail: h.raw,
        };
        state = { ...state, server: input };
        draw();
        return;
      }
      current = { ...current, serverUrl: v.normalizedUrl, certFingerprint: v.nextFingerprint };
      try {
        await ctx.host.sessionLogin(input.username, input.password);
      } catch (e) {
        const h = classifyError(e);
        flash = { text: `地址已连通，但登录没成功：${h.title}。${h.next}`, tone: "danger", detail: h.raw };
        state = { ...state, server: input };
        draw();
        return;
      }
      loggedIn = true;
      state = { ...state, server: { ...input, password: "" } };
      issues = [];
      flash = { text: `服务器握手通过并已登录（${probe.hello?.serverVersion ?? "版本未知"}）。`, tone: "success" };
      await setStep("semester");
    }
  };

  const drawSemesterStep = (): void => {
    const card = node("section", "card");
    add(card, node("h2", "", "2 学期"));
    const name = textInput("text", state.semester.name, "sem-name");
    name.placeholder = "如：2026 秋";
    const start = textInput("date", state.semester.startDate, "sem-start");
    const end = textInput("date", state.semester.endDate, "sem-end");
    const weeks = textInput("number", String(state.semester.totalWeeks), "sem-weeks");
    weeks.min = "1";
    add(card, field("学期名称", name), field("开始日期", start), field("结束日期", end), field("总周数", weeks));
    const next = button("保存并继续", () => {
      const input: wizard.SemesterInput = {
        name: name.value,
        startDate: start.value,
        endDate: end.value,
        totalWeeks: Number(weeks.value),
      };
      issues = wizard.validateSemester(input);
      if (issues.length > 0) {
        draw();
        return;
      }
      const keepingConfirmed = state.periods.templateConfirmed;
      state = {
        ...state,
        semester: input,
        periods: keepingConfirmed ? state.periods : { ...state.periods, name: wizard.periodNameFor(input.name) },
        step: "source",
      };
      dirtySinceCommit = state.commit !== null;
      flash = null;
      void persist().then(draw);
    });
    const nav = node("div", "toolbar");
    add(nav, next);
    add(card, nav);
    add(root, card);
  };

  const drawPeriodsStep = (): void => {
    const card = node("section", "card");
    add(card, node("h2", "", "4 节次时间配置（可选）"));

    // §6.1：首启不强制作息。不提供时课表只按节次参与比对（§6.4 slots 模式）。
    const choiceNone = document.createElement("input");
    choiceNone.type = "radio";
    choiceNone.name = "wiz-periods-mode";
    choiceNone.id = "per-mode-none";
    choiceNone.checked = !state.periods.provided;
    const choiceCustom = document.createElement("input");
    choiceCustom.type = "radio";
    choiceCustom.name = "wiz-periods-mode";
    choiceCustom.id = "per-mode-custom";
    choiceCustom.checked = state.periods.provided;
    const labelOf = (box: HTMLInputElement, title: string, desc: string): HTMLElement => {
      const label = node("label", "choice");
      label.setAttribute("for", box.id);
      add(label, node("span", "link-title", title), node("span", "link-desc", desc));
      const wrap = node("div", "check");
      add(wrap, box, label);
      return wrap;
    };
    const setProvided = (provided: boolean): void => {
      state = { ...state, periods: { ...state.periods, provided } };
      void persist().then(draw);
    };
    choiceNone.addEventListener("change", () => setProvided(false));
    choiceCustom.addEventListener("change", () => setProvided(true));
    add(
      card,
      labelOf(choiceNone, "不提供作息（按节次比对）", "跳过作息配置，课表只按节次参与比对；课间与上下课时间不参与计算。"),
      labelOf(choiceCustom, "配置节次时间", "逐日设置节数与起止时间，比对时换算为真实钟点。"),
    );

    if (!state.periods.provided) {
      add(card, notice("本次不创建作息配置：导入与发布仍照常，比对时会自动切换为按节次比对。", "info"));
      const skip = button("保存并继续", () => {
        state = { ...state, periods: { ...state.periods, provided: false }, step: "done" };
        dirtySinceCommit = state.commit !== null;
        issues = [];
        flash = null;
        void persist().then(draw);
      });
      const nav = node("div", "toolbar");
      add(nav, skip);
      add(card, nav);
      add(root, card);
      return;
    }

    add(card, node("p", "muted", "逐日设置节数与起止；默认模板必须确认后才能继续。"));
    const name = textInput("text", state.periods.name, "per-name");
    add(card, field("配置名称", name));

    const rowInputs: Array<{
      weekday: number;
      count: HTMLInputElement;
      start: HTMLInputElement;
      lesson: HTMLInputElement;
      brk: HTMLInputElement;
      groups: HTMLInputElement;
      sectionBreaks: HTMLInputElement;
    }> = [];
    const rows: Array<Array<Node | string>> = [];
    for (const row of state.periods.rows) {
      const count = textInput("number", String(row.count), `per-count-${row.weekday}`);
      count.min = "0";
      count.max = "20";
      const start = textInput("time", row.startTime, `per-start-${row.weekday}`);
      const lesson = textInput("number", String(row.lessonMinutes), `per-lesson-${row.weekday}`);
      const brk = textInput("number", String(row.breakMinutes), `per-break-${row.weekday}`);
      // E-1：大节分组 + 段间休息（午休就是一个大的段间休息）。
      const groups = textInput("text", row.groups ?? "", `per-groups-${row.weekday}`);
      groups.placeholder = "2,2,2,2";
      const sectionBreaks = textInput("text", row.sectionBreaks ?? "", `per-sbreaks-${row.weekday}`);
      sectionBreaks.placeholder = "20,140,20";
      rowInputs.push({ weekday: row.weekday, count, start, lesson, brk, groups, sectionBreaks });
      const endTime = wizard.dayEndTime(row);
      const endCell = node("span", "tnum", endTime ?? "—");
      rows.push([
        wizard.WEEKDAY_LABELS[row.weekday] ?? String(row.weekday),
        count,
        start,
        lesson,
        brk,
        groups,
        sectionBreaks,
        endCell,
      ]);
    }
    add(
      card,
      table(["星期", "节数", "首节开始", "每节分钟", "大节课间", "大节分组", "段间休息", "测算结束"], rows),
    );
    add(
      card,
      node(
        "p",
        "muted",
        "大节分组：每段包含几小节（如 2,2,2,2）；段间休息：段与段之间的分钟数（如 20,140,20，140 即午休）。分组留空表示逐节连排。",
      ),
    );

    const readRows = (): wizard.PeriodRow[] =>
      rowInputs.map((r) => ({
        weekday: r.weekday,
        count: Number(r.count.value),
        startTime: r.start.value,
        lessonMinutes: Number(r.lesson.value),
        breakMinutes: Number(r.brk.value),
        groups: r.groups.value,
        sectionBreaks: r.sectionBreaks.value,
        sectionBreakMinutes: 20,
      }));

    const refresh = (): void => {
      state = { ...state, periods: { ...state.periods, name: name.value, rows: readRows() } };
      void persist().then(draw);
    };
    const template = button(
      "使用默认模板",
      () => {
        state = {
          ...state,
          periods: { ...wizard.defaultPeriodInput(state.semester.name), name: name.value || wizard.periodNameFor(state.semester.name) },
        };
        flash = { text: "已填入默认模板：4 大节连排 + 午休（08:00–17:40），请核对后勾选确认。", tone: "warning" };
        void persist().then(draw);
      },
      { secondary: true },
    );
    // E-1：一键把当前节数按「2 小节一段」重排，并把午休放到第 2、3 段之间。
    const bigBlocks = button(
      "按大节重排（含午休）",
      () => {
        const next = readRows().map((row) => {
          if (row.count === 0) return row;
          const sizes: number[] = [];
          let left = row.count;
          while (left > 0) {
            const size = Math.min(2, left);
            sizes.push(size);
            left -= size;
          }
          const breaks = sizes
            .slice(0, -1)
            .map((_, index) => (index === 1 ? 140 : row.sectionBreakMinutes ?? 20));
          return {
            ...row,
            // 大节内部 45 分钟一节 + 10 分钟课间，段间按上面设定的休息。
            lessonMinutes: row.lessonMinutes || 45,
            breakMinutes: row.breakMinutes,
            groups: sizes.join(","),
            sectionBreaks: breaks.join(","),
          };
        });
        state = { ...state, periods: { ...state.periods, name: name.value, rows: next } };
        flash = { text: "已按大节重排：每 2 小节一段，第 2、3 段之间为 140 分钟午休。请核对结束时间。", tone: "warning" };
        void persist().then(draw);
      },
      { secondary: true },
    );
    const copyMonFri = button(
      "复制到周一至周五",
      () => {
        state = { ...state, periods: { ...state.periods, name: name.value, rows: wizard.copyPeriodDay(readRows(), rowInputs[0]?.weekday ?? 1, "mon-fri") } };
        void persist().then(draw);
      },
      { secondary: true },
    );
    const copyAll = button(
      "复制到全周",
      () => {
        state = { ...state, periods: { ...state.periods, name: name.value, rows: wizard.copyPeriodDay(readRows(), rowInputs[0]?.weekday ?? 1, "all-week") } };
        void persist().then(draw);
      },
      { secondary: true },
    );
    const recalc = button("重新测算结束时间", refresh, { secondary: true });
    const toolbar = node("div", "toolbar");
    add(toolbar, template, bigBlocks, copyMonFri, copyAll, recalc);
    add(card, toolbar);

    const confirm = checkbox("per-template-confirm", "我已确认将使用以上作息（默认模板须确认）", state.periods.templateConfirmed);
    confirm.box.addEventListener("change", () => {
      state = { ...state, periods: { ...state.periods, templateConfirmed: confirm.box.checked } };
      void persist();
    });
    add(card, confirm.wrap);

    const next = button("保存并继续", () => {
      const input: wizard.PeriodInput = {
        provided: true,
        name: name.value,
        rows: readRows(),
        templateUsed: state.periods.templateUsed,
        templateConfirmed: confirm.box.checked,
      };
      issues = wizard.validatePeriods(input);
      if (issues.length > 0) {
        state = { ...state, periods: input };
        draw();
        return;
      }
      state = { ...state, periods: input, step: "done" };
      dirtySinceCommit = state.commit !== null;
      issues = [];
      flash = null;
      void persist().then(draw);
    });
    const nav = node("div", "toolbar");
    add(nav, next);
    add(card, nav);
    add(root, card);
  };

  const drawSourceStep = (): void => {
    const card = node("section", "card");
    add(card, node("h2", "", "3 课表来源"));
    add(card, node("p", "muted", "先决定课表怎么进来；作息可在下一步按需配置，也可以不提供。"));
    for (const option of wizard.SOURCE_OPTIONS) {
      const box = document.createElement("input");
      box.type = "radio";
      box.name = "wiz-source";
      box.value = option.id;
      box.id = `src-${option.id}`;
      box.checked = state.source === option.id;
      box.addEventListener("change", () => {
        state = { ...state, source: option.id };
        void persist();
      });
      const label = node("label", "choice");
      label.setAttribute("for", box.id);
      add(label, node("span", "link-title", option.label), node("span", "link-desc", option.description));
      const wrap = node("div", "check");
      add(wrap, box, label);
      add(card, wrap);
    }
    const next = button("继续", () => {
      if (!state.source) {
        issues = [{ field: "source", message: "请选择课表来源" }];
        draw();
        return;
      }
      state = { ...state, step: "periods" };
      issues = [];
      flash = null;
      void persist().then(draw);
    });
    const nav = node("div", "toolbar");
    add(nav, next);
    add(card, nav);
    add(root, card);
  };

  const drawDoneStep = (): void => {
    const card = node("section", "card");
    add(card, node("h2", "", "5 完成"));
    const slotCount = state.periods.provided
      ? wizard.buildTimeConfigPayload(state.periods, wizard.periodNameFor(state.semester.name)).slots.length
      : 0;
    add(
      card,
      defList([
        ["服务器", current.serverUrl || "未配置"],
        ["学期", state.semester.name],
        ["起止", `${state.semester.startDate} ～ ${state.semester.endDate}`],
        ["总周数", `${state.semester.totalWeeks} 周`],
        [
          "作息",
          state.periods.provided ? `${state.periods.name}（${slotCount} 节/周）` : "不提供（按节次比对）",
        ],
        ["课表来源", wizard.SOURCE_OPTIONS.find((o) => o.id === state.source)?.label ?? "未选择"],
        [
          "保存状态",
          state.commit
            ? state.commit.timeConfigId
              ? `已创建（作息 ${state.commit.timeConfigId.slice(0, 8)}…）`
              : "已创建（不提供作息）"
            : "尚未保存到服务器",
        ],
      ]),
    );
    if (state.commit) {
      add(
        card,
        notice(
          state.commit.timeConfigId
            ? "学期草稿与作息配置已在服务器创建。"
            : "学期草稿已在服务器创建（不提供作息）。",
          "success",
        ),
      );
    }
    // A-6：按钮文案必须反映真实落点（选 PDF 来源时跳的是导入页，不是课表页）。
    const action = wizard.finishActionLabel(state.source, state.commit !== null);
    add(card, node("p", "muted", action.hint));
    const enter = button(action.label, () => void finish());
    const nav = node("div", "toolbar");
    add(nav, enter);
    add(card, nav);
    add(root, card);

    async function finish(): Promise<void> {
      // 首次提交走新建；已提交后又改过输入走版本更新，重复点击不产生重复配置版本。
      if (!state.commit || dirtySinceCommit) {
        const result = await commitWizard(ctx, state);
        if (result.error) {
          flash = { text: result.error, tone: "danger" };
          draw();
          return;
        }
        state = result.state;
        dirtySinceCommit = false;
        await persist();
      }
      const route = wizard.SOURCE_OPTIONS.find((o) => o.id === state.source)?.route ?? "/plugins/schedule-view";
      ctx.navigate(route);
    }
  };

  draw();
}

/** 写通道薄封装：主机桥拒绝（未运行在 Tauri / 命令缺失）也转成失败结果，页面不崩溃。 */
async function safeWrite(ctx: Ctx, method: string, path: string, body: unknown): Promise<WriteResultLike> {
  try {
    return await ctx.host.dataWrite(method, path, body);
  } catch (e) {
    const raw = errText(e);
    // A-4：区分"网络没送到"和"内核不可用"，否则用户看到"未知错误"会以为数据已保存。
    const offline = /transport|tls|dns|timed out|connect/i.test(raw);
    return {
      status: 0,
      body: { code: offline ? "OFFLINE" : "HOST_UNAVAILABLE", message: raw },
    };
  }
}

async function commitWizard(
  ctx: Ctx,
  state: wizard.WizardState,
): Promise<{ state: wizard.WizardState; error: string | null }> {
  // 不提供作息：跳过作息写入，草稿的 time_config_id 保持/落为 null。
  let timeConfigId = state.periods.provided ? (state.commit?.timeConfigId ?? "") : "";
  if (state.periods.provided) {
    const payload = wizard.buildTimeConfigPayload(state.periods, wizard.periodNameFor(state.semester.name));
    if (!timeConfigId) {
      const res = await safeWrite(ctx, "POST", "/api/v1/time-configs", payload);
      const out = parseWriteResult(res);
      if (!out.ok) return { state, error: `创建作息配置失败：${reasonText(out)}` };
      timeConfigId = stringField(res.body, ["config", "id"]);
      if (!timeConfigId) return { state, error: "创建作息配置失败：响应缺少 config.id" };
    } else {
      const res = await safeWrite(ctx, "PUT", `/api/v1/time-configs/${timeConfigId}`, payload);
      const out = parseWriteResult(res);
      if (!out.ok) return { state, error: `更新作息配置失败：${reasonText(out)}` };
      timeConfigId = stringField(res.body, ["config", "id"]) || timeConfigId;
    }
  }

  const configForSchedule = timeConfigId || null;
  let scheduleId = state.commit?.scheduleId ?? "";
  if (wizard.shouldCreateNewSchedule(state.commit, state.semester)) {
    const res = await safeWrite(ctx, "POST", "/api/v1/schedules", wizard.buildSchedulePayload(state.semester, configForSchedule));
    const out = parseWriteResult(res);
    if (!out.ok) return { state, error: `创建学期草稿失败：${reasonText(out)}` };
    scheduleId = stringField(res.body, ["schedule", "id"]);
    if (!scheduleId) return { state, error: "创建学期草稿失败：响应缺少 schedule.id" };
  } else {
    const res = await safeWrite(ctx,
      "PATCH",
      `/api/v1/schedules/${scheduleId}`,
      wizard.buildSchedulePatch(state.semester, configForSchedule),
    );
    const out = parseWriteResult(res);
    if (!out.ok) return { state, error: `更新学期草稿失败：${reasonText(out)}` };
  }
  return {
    state: { ...state, commit: { timeConfigId, scheduleId, scheduleTermName: state.semester.name.trim() } },
    error: null,
  };
}

// ---------------------------------------------------------------------------
// 账号管理
// ---------------------------------------------------------------------------

async function renderAdmin(ctx: Ctx, root: HTMLElement): Promise<void> {
  ctx.states.renderLoading(root, "加载账号");
  const session = await ctx.host.sessionCurrent();
  if (!session) {
    ctx.states.renderEmpty(root, "尚未登录", "登录后才能查看与管理账号。", "去登录", () => ctx.navigate("/login"));
    return;
  }
  if (!isAdmin(session)) {
    ctx.states.renderForbidden(root, "仅管理员可管理账号。你可以在「我的登录记录」查看本人登录记录。");
    return;
  }
  const currentId = stringField(session, ["id"]);
  let users = toUserRows(await ctx.host.dataQuery("users"));
  let flash: { text: string; tone: Tone } | null = null;
  /** E-2：建号成功后要交给同学的信息（不进同步通道，只在本次会话里显示）。 */
  let handoff: { username: string; displayName: string } | null = null;

  const reload = async (): Promise<void> => {
    users = toUserRows(await ctx.host.dataQuery("users"));
  };

  const patchUser = async (id: string, body: Record<string, unknown>, okText: string): Promise<void> => {
    const out = parseWriteResult(await safeWrite(ctx, "PATCH", `/api/v1/admin/users/${id}`, body));
    if (!out.ok) {
      flash = { text: `${okText}失败：${reasonText(out)}`, tone: "danger" };
      draw();
      return;
    }
    await reload();
    flash = { text: okText, tone: "success" };
    draw();
  };

  const draw = (): void => {
    root.replaceChildren();
    add(root, pageHead("账号管理", "新同学登录即自动占坑；本页建号仅作辅助。可启用/停用、调整角色与吊销会话；最后一名管理员受保护。"));
    add(root, notice("账号列表来自本地同步镜像；所有写操作在线直连服务器，以服务器校验为准。", "info"));
    add(root, flashBlock(flash));
    if (handoff) add(root, handoffCard(handoff));

    const create = node("section", "card");
    add(create, node("h2", "", "建号"));
    add(
      create,
      node(
        "p",
        "muted",
        "登录即占坑已启用：新同学用自己的用户名 + 固定密码登录就会自动建号，本页建号仅作辅助。用户名不限格式，NFC 规范化后全局唯一；账号总数上限 6（含管理员与已停用账号），满员时任何入口都不能新增。新账号的初始密码＝服务器统一固定密码（部署服务器时在 .env 里设置的 FIXED_PASSWORD），建号成功后会给出一键复制卡片。",
      ),
    );
    const username = textInput("text", "", "admin-new-username");
    const display = textInput("text", "", "admin-new-display");
    display.placeholder = "留空则与用户名相同";
    add(create, field("用户名", username), field("昵称", display));
    const toolbar = node("div", "toolbar");
    add(
      toolbar,
      button("创建账号", () => void createUser()),
    );
    add(create, toolbar);
    add(root, create);

    async function createUser(): Promise<void> {
      const v = validateCreateUser(
        username.value,
        display.value,
        users.map((u) => u.username),
      );
      if (!v.ok) {
        flash = { text: v.duplicateWarning ?? v.issues[0].message, tone: "danger" };
        draw();
        return;
      }
      const out = parseWriteResult(
        await safeWrite(ctx, "POST", "/api/v1/admin/users", {
          username: v.normalizedUsername,
          display_name: display.value.trim() || v.normalizedUsername,
        }),
      );
      if (!out.ok) {
        flash = { text: `建号失败：${reasonText(out)}`, tone: "danger" };
        draw();
        return;
      }
      await reload();
      handoff = { username: v.normalizedUsername, displayName: display.value.trim() || v.normalizedUsername };
      flash = { text: `已创建账号「${v.normalizedUsername}」。下面这张卡片请转给该同学。`, tone: "success" };
      draw();
    }

    async function resetPassword(id: string, username: string): Promise<void> {
      const out = parseWriteResult(
        await safeWrite(ctx, "POST", `/api/v1/admin/users/${encodeURIComponent(id)}/reset-password`, {}),
      );
      flash = out.ok
        ? { text: `${username} 的密码已重置为服务器统一固定密码。`, tone: "success" }
        : { text: `重置失败：${reasonText(out)}`, tone: "danger" };
      draw();
    }

    const list = node("section", "card");
    add(list, node("h2", "", `账号列表（${users.length}）`));
    const rowsView = accountRows(users, currentId);
    if (rowsView.length === 0) {
      ctx.states.renderEmpty(list, "还没有账号数据", "等待首次同步后这里会显示服务器上的账号。");
      add(root, list);
      return;
    }
    const rows: Array<Array<Node | string>> = rowsView.map((u) => {
      const actions = node("div", "toolbar");
      const nextStatus = u.status === "active" ? "disabled" : "active";
      const statusGuard = guardAdminChange(users, u.id, { status: nextStatus }, currentId);
      const toggle = button(
        u.status === "active" ? "停用" : "启用",
        () => void patchUser(u.id, { status: nextStatus }, `${u.username} 已${nextStatus === "disabled" ? "停用" : "启用"}`),
        { secondary: true, disabled: statusGuard.blocked, title: statusGuard.message },
      );
      const roleSelect = document.createElement("select");
      for (const [value, label] of [
        ["user", "普通用户"],
        ["admin", "管理员"],
      ] as const) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        opt.selected = u.role === value;
        roleSelect.appendChild(opt);
      }
      roleSelect.setAttribute("aria-label", `${u.username} 的角色`);
      roleSelect.addEventListener("change", () => {
        const target = roleSelect.value as "user" | "admin";
        const guard = guardAdminChange(users, u.id, { role: target }, currentId);
        if (guard.blocked) {
          roleSelect.value = u.role;
          flash = { text: guard.message, tone: "danger" };
          draw();
          return;
        }
        void patchUser(u.id, { role: target }, `${u.username} 的角色已调整为${target === "admin" ? "管理员" : "普通用户"}`);
      });
      add(actions, toggle, roleSelect);
      // E-2：同学忘记密码/管理员换过 FIXED_PASSWORD 后的唯一恢复入口。
      add(
        actions,
        button("重置密码", () => void resetPassword(u.id, u.username), {
          secondary: true,
          title: `把 ${u.username} 的密码重置为服务器统一固定密码`,
        }),
      );
      const flags: string[] = [];
      if (u.isSelf) flags.push("本人");
      if (u.lastActiveAdmin) flags.push("最后一名管理员");
      if (u.disableBlockedReason) flags.push(u.disableBlockedReason);
      const nameCell = node("div");
      add(nameCell, node("span", "", u.username), u.isSelf ? node("span", "muted", "（本人）") : null);
      return [
        nameCell,
        u.displayName,
        node("div", "", u.roleLabel),
        pill(u.statusLabel, u.status === "active" ? "success" : "neutral"),
        node("span", "tnum", formatTimestamp(u.createdAt)),
        actions,
        node("span", "muted", flags.join("；")),
      ];
    });
    add(list, table(["用户名", "昵称", "角色", "状态", "创建时间", "操作", "备注"], rows));
    add(root, list);

    const revoke = node("section", "card");
    add(revoke, node("h2", "", "吊销指定用户会话"));
    add(
      revoke,
      node(
        "p",
        "muted",
        "服务器按会话 ID 吊销；规格端点清单未提供会话列表接口，需已知会话 ID（可从用户的登录审计与设备记录中定位）。",
      ),
    );
    const sessionId = textInput("text", "", "admin-session-id");
    sessionId.placeholder = "会话 ID";
    add(revoke, field("会话 ID", sessionId));
    const revokeBar = node("div", "toolbar");
    add(
      revokeBar,
      button("吊销会话", () => void revokeSession()),
    );
    add(revoke, revokeBar);
    add(root, revoke);

    async function revokeSession(): Promise<void> {
      const id = sessionId.value.trim();
      if (!id) {
        flash = { text: "请填写会话 ID", tone: "danger" };
        draw();
        return;
      }
      const out = parseWriteResult(
        await safeWrite(ctx, "POST", `/api/v1/admin/sessions/${encodeURIComponent(id)}/revoke`, {}),
      );
      flash = out.ok
        ? { text: "会话已吊销。", tone: "success" }
        : { text: `吊销失败：${reasonText(out)}`, tone: "danger" };
      draw();
    }

    const links = node("div", "toolbar");
    const a = document.createElement("a");
    a.href = `#${BASE}/logins`;
    a.textContent = "查看我的登录记录";
    links.appendChild(a);
    add(root, links);
  };

  draw();
}

// ---------------------------------------------------------------------------
// 我的登录记录
// ---------------------------------------------------------------------------

async function renderLogins(ctx: Ctx, root: HTMLElement): Promise<void> {
  ctx.states.renderLoading(root, "加载登录记录");
  const session = await ctx.host.sessionCurrent();
  if (!session) {
    ctx.states.renderEmpty(root, "尚未登录", "登录后才能查看本人最近的登录记录。", "去登录", () => ctx.navigate("/login"));
    return;
  }
  let result: { status: number; body: unknown };
  try {
    result = await ctx.host.dataGet("/api/v1/users/me/logins");
  } catch (e) {
    ctx.states.renderError(root, {
      what: "无法读取最近登录记录",
      why: `当前内核的写通道不接受只读 GET 请求（${errText(e)}）`,
      action: "返回引导与管理",
      onAction: () => ctx.navigate(BASE),
    });
    return;
  }
  const out = parseWriteResult(result);
  if (!out.ok) {
    ctx.states.renderError(root, {
      what: "无法读取最近登录记录",
      why: reasonText(out),
      action: "重试",
      onAction: () => void renderLogins(ctx, root),
    });
    return;
  }
  const events = toLoginEvents(Array.isArray(result.body) ? result.body : []);
  root.replaceChildren();
  add(root, pageHead("我的登录记录", "最近 20 次登录；仅本人可见。"));
  if (events.length === 0) {
    ctx.states.renderEmpty(root, "还没有登录记录", "下次登录后这里会显示时间与来源 IP。", "返回", () => ctx.navigate(BASE));
    return;
  }
  add(
    root,
    table(
      ["登录时间", "来源 IP"],
      events.map((e) => [node("span", "tnum", formatTimestamp(e.createdAt)), node("span", "tnum", e.sourceIp || "未记录")]),
    ),
  );
}

// ---------------------------------------------------------------------------
// 治理记录
// ---------------------------------------------------------------------------

interface GovernanceData {
  people: Map<string, string>;
  proposals: Proposal[];
  electorate: ReturnType<typeof toElectorate>;
  votes: ReturnType<typeof toVotes>;
  events: ReturnType<typeof toVoteEvents>;
}

async function renderGovernance(ctx: Ctx, root: HTMLElement, flash?: { text: string; tone: Tone }): Promise<void> {
  ctx.states.renderLoading(root, "加载治理记录");
  const session = await ctx.host.sessionCurrent();
  if (!session) {
    ctx.states.renderEmpty(root, "尚未登录", "治理记录需要登录后查看（记名投票对全体成员公开）。", "去登录", () =>
      ctx.navigate("/login"),
    );
    return;
  }
  const currentId = stringField(session, ["id"]);
  const data = await loadGovernance(ctx);
  let showTallyFor: string | null = null;

  const reload = async (message: { text: string; tone: Tone }): Promise<void> => {
    await renderGovernance(ctx, root, message);
  };

  root.replaceChildren();
  add(root, pageHead("治理记录", "系统级更新的提案、选民快照与记名票全程公开；投票不产生自动部署。"));
  add(root, flashBlock(flash ?? null));

  const form = node("section", "card");
  add(form, node("h2", "", "发起提案"));
  const title = textInput("text", "", "gov-title");
  title.placeholder = "标题（≤200 字）";
  const reason = document.createElement("textarea");
  reason.rows = 4;
  reason.id = "gov-reason";
  reason.placeholder = "理由（≤4000 字）";
  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".schedpkg";
  file.id = "gov-file";
  const hashLine = node("p", "muted mono", "尚未选择包文件");
  let picked: { name: string; sha256: string } | null = null;
  file.addEventListener("change", () => {
    const f = file.files?.[0];
    if (!f) {
      picked = null;
      hashLine.textContent = "尚未选择包文件";
      return;
    }
    void (async () => {
      hashLine.textContent = `正在计算 ${f.name} 的 SHA-256…`;
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const digest = await sha256Hex(bytes);
        picked = { name: f.name, sha256: digest };
        hashLine.textContent = `${f.name} ・ SHA-256 ${digest}`;
      } catch (e) {
        picked = null;
        hashLine.textContent = `计算失败：${errText(e)}`;
      }
    })();
  });
  add(form, field("标题", title), field("理由", reason), field("包文件", file), hashLine);
  const createBar = node("div", "toolbar");
  add(
    createBar,
    button("发起提案", () => void create()),
  );
  add(form, createBar);
  add(root, form);

  async function create(): Promise<void> {
    const input = {
      title: title.value,
      reason: reason.value,
      packageName: picked?.name ?? "",
      packageSha256: picked?.sha256 ?? "",
    };
    const issues = validateProposalForm(input);
    if (issues.length > 0) {
      await reload({ text: issues.map((i) => i.message).join("；"), tone: "danger" });
      return;
    }
    const out = parseWriteResult(await safeWrite(ctx, "POST", "/api/v1/proposals", buildProposalPayload(input)));
    if (!out.ok) {
      await reload({ text: `发起提案失败：${reasonText(out)}`, tone: "danger" });
      return;
    }
    await reload({ text: "提案已创建：选民快照与门槛已冻结。", tone: "success" });
  }

  const list = node("div");
  add(root, list);
  const proposals = sortProposals(data.proposals);
  if (proposals.length === 0) {
    ctx.states.renderEmpty(list, "还没有提案", "系统级更新需要先发起提案并投票；在上方选择 .schedpkg、填写标题与理由即可。", "填写上方表单", () =>
      title.focus(),
    );
    return;
  }

  for (const proposal of proposals) {
    const ids = data.electorate.filter((e) => e.proposalId === proposal.id).map((e) => e.userId);
    const view = buildProposalView(proposal, ids, data.votes, data.events, data.people, currentId);
    const card = node("article", "card");
    const head = node("div", "card-head");
    add(
      head,
      node("h2", "", proposal.title),
      pill(statusLabel(proposal.status), statusTone(proposal.status)),
    );
    add(card, head);
    add(card, node("p", "muted", `提案人 ${view.proposerName} ・ 发起 ${formatTimestamp(proposal.createdAt)} ・ 状态 ${statusLabel(proposal.status)}`));
    add(card, node("p", "prewrap", proposal.reason));
    const pkgLine = node("p");
    add(pkgLine, "包：", node("span", "mono", proposal.packageName), " ・ SHA-256：", node("span", "mono tnum", proposal.packageSha256));
    add(card, pkgLine);
    for (const line of view.progressLines) add(card, node("p", "tnum", line));

    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = `选民快照与记名票（${ids.length} 人）`;
    details.appendChild(summary);
    add(details, node("p", "muted", `选民：${view.electorate.map((p) => p.name).join("、") || "（快照为空）"}`));
    add(
      details,
      table(
        ["成员", "当前票", "最后改票时间"],
        view.votes.map((v) => [
          v.isViewer ? `${v.name}（本人）` : v.name,
          v.ballot ? pill(v.ballotLabel, v.ballot === "abstain" ? "neutral" : "info") : "未投票",
          node("span", "tnum", v.updatedAt ? formatTimestamp(v.updatedAt) : "—"),
        ]),
      ),
    );
    const historyTitle = node("p", "muted", "改票留痕（时间与前后票）：");
    add(details, historyTitle);
    const historyList = node("ul", "timeline");
    let historyCount = 0;
    for (const person of view.histories) {
      for (const change of person.changes) {
        historyCount += 1;
        add(historyList, node("li", "", `${formatTimestamp(change.at)} ・ ${person.name}：${change.from} → ${change.to}`));
      }
    }
    if (historyCount === 0) add(details, node("p", "muted", "暂无改票记录。"));
    else add(details, historyList);
    add(details, node("p", "muted", "历史时间线："));
    const timeline = node("ul", "timeline");
    for (const entry of view.timeline) add(timeline, node("li", "", `${formatTimestamp(entry.at)} ・ ${entry.text}`));
    add(details, timeline);
    add(card, details);

    const actions = node("div", "toolbar");
    if (proposal.status === "voting") {
      for (const ballot of ["approve", "reject", "abstain"] as Ballot[]) {
        add(
          actions,
          button(
            ballotLabel(ballot),
            () => void castVote(proposal, ballot),
            {
              secondary: view.viewerBallot !== ballot,
              disabled: !view.canVote,
              title: view.canVote ? "" : "你不在本次选民快照内，不能投票",
            },
          ),
        );
      }
    }
    if (view.canWithdraw) {
      add(actions, button("撤回提案", () => void withdraw(proposal), { secondary: true }));
    }
    add(
      actions,
      button(
        "计票重算（本地）",
        () => {
          showTallyFor = showTallyFor === proposal.id ? null : proposal.id;
          drawTally();
        },
        { secondary: true },
      ),
    );
    add(card, actions);

    const tallyBox = node("div");
    card.appendChild(tallyBox);
    const drawTally = (): void => {
      tallyBox.replaceChildren();
      if (showTallyFor !== proposal.id) return;
      const note = view.recompute.note;
      add(tallyBox, notice(note, view.recompute.matchesStored ? "success" : "warning"));
      add(
        tallyBox,
        node(
          "p",
          "muted tnum",
          `赞成 ${view.recompute.tally.approve} ・ 反对 ${view.recompute.tally.reject} ・ 弃权 ${view.recompute.tally.abstain} ・ 门槛 ${view.recompute.tally.threshold} ・ 选民 ${view.recompute.tally.electorateSize}`,
        ),
      );
    };
    add(list, card);

    async function castVote(target: Proposal, ballot: Ballot): Promise<void> {
      const out = parseWriteResult(
        await safeWrite(ctx, "POST", `/api/v1/proposals/${target.id}/votes`, { ballot }),
      );
      if (!out.ok) {
        await reload({ text: `投票失败：${reasonText(out)}`, tone: "danger" });
        return;
      }
      await reload({ text: `已提交「${ballotLabel(ballot)}」。`, tone: "success" });
    }

    async function withdraw(target: Proposal): Promise<void> {
      const out = parseWriteResult(await safeWrite(ctx, "POST", `/api/v1/proposals/${target.id}/withdraw`, {}));
      if (!out.ok) {
        await reload({ text: `撤回失败：${reasonText(out)}`, tone: "danger" });
        return;
      }
      await reload({ text: "提案已撤回。", tone: "success" });
    }
  }
}

function statusTone(status: ProposalStatus): Tone {
  switch (status) {
    case "approved":
      return "success";
    case "rejected":
      return "danger";
    case "withdrawn":
      return "neutral";
    case "voting":
      return "info";
  }
}

async function loadGovernance(ctx: Ctx): Promise<GovernanceData> {
  const [users, proposals, electorate, votes, events] = await Promise.all([
    ctx.host.dataQuery("users"),
    ctx.host.dataQuery("update_proposals"),
    ctx.host.dataQuery("proposal_electorate"),
    ctx.host.dataQuery("votes"),
    ctx.host.dataQuery("vote_events"),
  ]);
  const people = new Map(toUserRows(users).map((u) => [u.id, u.displayName]));
  return {
    people,
    proposals: toProposals(proposals),
    electorate: toElectorate(electorate),
    votes: toVotes(votes),
    events: toVoteEvents(events),
  };
}

// ---------------------------------------------------------------------------
// 包安装器
// ---------------------------------------------------------------------------

interface PickedPackage {
  filename: string;
  bytes: Uint8Array;
  contentSha256: string;
}

async function renderInstaller(ctx: Ctx, root: HTMLElement): Promise<void> {
  ctx.states.renderLoading(root, "加载安装器");
  const [caps, proposalRows] = await Promise.all([ctx.host.platformCapabilities(), ctx.host.dataQuery("update_proposals")]);
  const proposals = toProposals(proposalRows);
  let picked: PickedPackage | null = null;
  let result: PreflightResult | null = null;
  let message: { text: string; tone: Tone } | null = null;
  let installing = false;

  root.replaceChildren();
  add(root, pageHead("包安装器", "选择 .schedpkg：客户端预校验 → 阅读信任声明 → 确认安装。"));
  const picker = node("section", "card");
  add(picker, node("h2", "", "选择安装包"));
  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".schedpkg";
  file.id = "pkg-file";
  add(picker, field("包文件", file));
  add(picker, node("p", "muted", "文件不会上传：客户端读取字节校验，安装经内核命令在本机完成。"));
  add(root, picker);

  const preview = node("div");
  add(root, preview);

  file.addEventListener("change", () => {
    const f = file.files?.[0];
    if (!f) return;
    void analyse(f);
  });

  async function analyse(selected: File): Promise<void> {
    picked = null;
    result = null;
    message = null;
    ctx.states.renderLoading(preview, "校验安装包");
    try {
      const bytes = new Uint8Array(await selected.arrayBuffer());
      const zip = readZipDirectory(bytes);
      if (!zip.ok) throw new Error(zip.error);
      const manifestEntry = zip.value.entries.find((e) => e.name === "manifest.json");
      if (!manifestEntry) throw new Error("包内缺少 manifest.json");
      const manifestText = new TextDecoder().decode(await readEntryBytes(bytes, manifestEntry));
      const manifest: unknown = JSON.parse(manifestText);
      const parts: ContentPart[] = [];
      for (const entry of zip.value.entries) {
        if (entry.isDirectory || entry.name === "manifest.json") continue;
        parts.push({ name: entry.name, bytes: await readEntryBytes(bytes, entry) });
      }
      const digest = await digestSha256(contentDigestInput(parts));
      const contentSha256 = toHex(digest);
      result = preflightPackage({
        filename: selected.name,
        manifest,
        kernelVersion: KERNEL_VERSION,
        acceptedDevGuideVersions: ACCEPTED_DEV_GUIDE,
        acceptedPluginGuideVersions: ACCEPTED_PLUGIN_GUIDE,
        availableHostApi: caps.hostApi,
        contentSha256,
      });
      picked = { filename: selected.name, bytes, contentSha256 };
      drawPreview();
    } catch (e) {
      ctx.states.renderError(preview, {
        what: "无法校验安装包",
        why: errText(e),
        action: "重新选择 .schedpkg 文件",
        onAction: () => file.click(),
      });
    }
  }

  function drawPreview(): void {
    preview.replaceChildren();
    if (!result || !picked) return;
    const info = result.info;
    if (info) {
      const approved = info.kind === "system" ? findApprovedProposal(proposals, info.sha256) : null;
      const card = node("section", "card");
      const head = node("div", "card-head");
      add(head, node("h2", "", "包信息"), pill(info.kind === "system" ? "系统包" : "插件", "info"));
      if (approved) add(head, pill("官方版本", "success"));
      add(card, head);
      add(
        card,
        defList([
          ["文件名", node("span", "mono", picked!.filename)],
          ["名称", info.name],
          ["作者", info.author],
          ["版本", node("span", "tnum", info.version)],
          ["kind", info.kind],
          ["devGuideVersion", info.devGuideVersion],
          ["pluginGuideVersion", info.pluginGuideVersion || "（系统包不要求）"],
          ["内核区间", `[${info.minKernel}, ${info.maxKernel}]（当前 ${KERNEL_VERSION}）`],
          ["声明 SHA-256", node("span", "mono tnum", info.sha256)],
          ["本地内容 SHA-256", node("span", "mono tnum", picked!.contentSha256)],
        ]),
      );
      if (info.kind === "system") add(card, notice(officialNotice(approved !== null), approved ? "success" : "warning"));
      add(card, issuesBlock(result.issues));
      if (result.warnings.length > 0) {
        const w = node("ul", "issues muted");
        for (const item of result.warnings) add(w, node("li", "", item.message));
        add(card, w);
      }
      add(root, card);
    }

    const trust = node("section", "card");
    add(trust, node("h2", "", "信任与安全声明"));
    const ol = node("ol", "trust");
    for (const line of trustStatement()) add(ol, node("li", "", line));
    add(trust, ol);
    add(trust, node("p", "muted", rollbackNotice(info?.kind ?? "plugin")));
    add(preview, trust);

    const bar = node("div", "toolbar");
    add(
      bar,
      button("确认安装", () => void install(), {
        disabled: !result.ok || installing || message?.tone === "success",
        title: message?.tone === "success" ? "本次已安装完成；重新安装同一版本需发新版本" : "",
      }),
      button("取消", () => {
        picked = null;
        result = null;
        message = null;
        preview.replaceChildren();
        file.value = "";
      }, { secondary: true }),
    );
    add(preview, bar);
    if (!result.ok && result.issues.length > 0) {
      add(preview, notice("预校验未通过：已阻止安装。", "danger"));
    }
    add(preview, flashBlock(message));
    if (message && message.tone === "success") {
      const after = node("div", "toolbar");
      add(
        after,
        button("重启应用使插件生效", () => void ctx.host.appRestart()),
        button("去插件管理", () => ctx.navigate(`${BASE}/plugins`), { secondary: true }),
      );
      add(preview, after);
    }

    async function install(): Promise<void> {
      if (!picked || !result?.ok || installing) return;
      // §7.5：系统包只校验、不自动部署；各人按包内 migration/rollback 手动升级并重启。
      if (result.info?.kind === "system") {
        message = {
          text: "系统包校验通过。系统包不做自动部署：请按包内 proposal.migration 与 rollback 说明手动替换并重启；服务器升级前先用 SQLite 备份。",
          tone: "info",
        };
        drawPreview();
        return;
      }
      installing = true;
      message = { text: "安装中…", tone: "info" };
      drawPreview();
      try {
        await ctx.host.pluginInstall(picked.filename, picked.bytes);
        message = { text: "安装完成。到「插件管理」启用后重启客户端即可加载。", tone: "success" };
      } catch (e) {
        message = { text: `安装失败：${errText(e)}`, tone: "danger" };
      }
      installing = false;
      drawPreview();
    }
  }
}

async function readEntryBytes(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const payload = entryPayload(bytes, entry);
  if (payload.method === 0) return payload.data;
  if (payload.method === 8) return inflateRaw(payload.data);
  throw new Error(`不支持的 ZIP 压缩方式 ${payload.method}（${entry.name}）`);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(asArrayBuffer(data));
  await writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return toHex(await digestSha256(bytes));
}

async function digestSha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", asArrayBuffer(bytes)));
}

/** 复制到独立 ArrayBuffer：WebCrypto / 流写入不接受 SharedArrayBuffer 的视图。 */
function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

// ---------------------------------------------------------------------------
// 插件管理
// ---------------------------------------------------------------------------

async function renderPluginManager(
  ctx: Ctx,
  root: HTMLElement,
  flash: { text: string; tone: Tone } | null = null,
): Promise<void> {
  ctx.states.renderLoading(root, "加载插件列表");
  let rows: unknown[] = [];
  try {
    rows = await ctx.host.pluginList();
  } catch (e) {
    ctx.states.renderError(root, {
      what: "无法读取插件列表",
      why: errText(e),
      action: "重试",
      onAction: () => void renderPluginManager(ctx, root),
    });
    return;
  }
  // §8.3：管理能力缺失时降级为只读，不调用不存在的命令。
  const canManage = await ctx.host.has("plugin.manage");
  const availability = managementAvailability(canManage ? ["plugin.manage"] : []);
  const groups = groupPlugins(toPluginRecords(rows));

  root.replaceChildren();
  const head = pageHead("插件管理", "全部插件的安装版本与当前启用版本；同一插件同一时刻只有一个启用版本。");
  if (availability.available) {
    const bar = node("div", "toolbar");
    add(bar, button("重启客户端使变更生效", () => void ctx.host.appRestart(), { secondary: true }));
    add(head, bar);
  }
  add(root, head);
  add(root, notice(availability.note, availability.available ? "info" : "warning"));
  add(root, flashBlock(flash));
  if (groups.length === 0) {
    ctx.states.renderEmpty(root, "还没有安装任何插件", "通过「包安装器」安装 .schedpkg。", "打开包安装器", () =>
      ctx.navigate(`${BASE}/installer`),
    );
    return;
  }

  async function run(action: () => Promise<void>, success: string): Promise<void> {
    try {
      await action();
      await renderPluginManager(ctx, root, { text: success, tone: "success" });
    } catch (e) {
      await renderPluginManager(ctx, root, { text: `操作失败：${errText(e)}`, tone: "danger" });
    }
  }

  for (const group of groups) {
    const card = node("section", "card");
    add(card, node("h2", "", group.pluginId));
    add(
      card,
      node("p", "muted", `作者 ${group.author || "未知"} ・ 当前启用 ${group.enabledVersion || "无"} ・ 安装版本 ${group.versions.length} 个`),
    );
    const rowsView: Array<Array<Node | string>> = group.versions.map((v) => {
      const actions = node("div", "toolbar");
      add(
        actions,
        button(
          "启用/切换到此版本",
          () =>
            void run(
              () => ctx.host.pluginEnable(group.pluginId, v.version),
              `已启用 ${group.pluginId} ${v.version}；重启客户端后加载。`,
            ),
          {
            secondary: true,
            disabled: !availability.available || v.isEnabled,
            title: v.isEnabled ? "该版本已启用" : availability.available ? "" : "当前主机未提供管理命令",
          },
        ),
        button(
          "停用当前版本",
          () =>
            void run(
              () => ctx.host.pluginDisable(group.pluginId, v.version),
              `已停用 ${group.pluginId} ${v.version}；重启客户端后生效。`,
            ),
          {
            secondary: true,
            disabled:
              !availability.available ||
              !v.isEnabled ||
              group.pluginId === "onboarding-admin",
            title:
              group.pluginId === "onboarding-admin"
                ? "「引导与管理」提供插件管理入口，停用后本机无法再恢复"
                : v.isEnabled
                  ? ""
                  : "只有当前启用版本可停用",
          },
        ),
        button(
          "删除旧版本",
          () => {
            if (!window.confirm(`删除 ${group.pluginId} ${v.version} 的安装目录？该操作不可撤销。`)) return;
            void run(
              () => ctx.host.pluginDeleteVersion(group.pluginId, v.version),
              `已删除 ${group.pluginId} ${v.version}。`,
            );
          },
          {
            secondary: true,
            disabled: !availability.available || !v.canDelete,
            title: v.canDelete ? "" : "当前启用或已卸载的版本不可删除",
          },
        ),
      );
      return [
        node("span", "tnum", v.version),
        v.author,
        pill(v.statusLabel, v.isEnabled ? "success" : "neutral"),
        node("span", "tnum", formatTimestamp(v.installedAt)),
        actions,
      ];
    });
    add(card, table(["版本", "作者", "状态", "安装时间", "操作"], rowsView));
    const bar = node("div", "toolbar");
    add(
      bar,
      button(
        "卸载插件",
        () => {
          if (!window.confirm(`卸载 ${group.pluginId} 会删除该插件的全部版本与文件，安装记录保留。确定？`)) return;
          void run(
            () => ctx.host.pluginUninstall(group.pluginId),
            `已卸载 ${group.pluginId}；重启客户端后生效。`,
          );
        },
        { secondary: true, disabled: !availability.available },
      ),
    );
    add(card, bar);
    add(root, card);
  }
}

// ---------------------------------------------------------------------------
// DOM 工具（仅表现，不含规则）
// ---------------------------------------------------------------------------

function injectStyles(surface: Surface): void {
  const style = document.createElement("style");
  style.textContent = PLUGIN_CSS;
  surface.shadow.appendChild(style);
}

const PLUGIN_CSS = `
.plugin-root h1 { margin-bottom: var(--space-1); }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--space-3); margin-bottom: var(--space-4); }
.page-head p { margin: var(--space-1) 0 0; }
.muted { color: var(--color-text-muted); font-size: var(--text-1); }
.card { border: 1px solid var(--color-border); border-radius: var(--radius-2); background: var(--color-surface); padding: var(--space-4); margin-bottom: var(--space-4); }
.card-head { display: flex; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; }
.card-head h2 { margin: 0; }
.toolbar { display: flex; gap: var(--space-2); flex-wrap: wrap; align-items: center; margin: var(--space-3) 0; }
.kv { display: grid; grid-template-columns: minmax(7rem, 12rem) 1fr; gap: var(--space-2) var(--space-4); margin: var(--space-2) 0 var(--space-3); }
.kv dt { color: var(--color-text-muted); font-size: var(--text-1); }
.kv dd { margin: 0; min-width: 0; }
.field { display: grid; grid-template-columns: minmax(7rem, 12rem) 1fr; align-items: center; gap: var(--space-2); margin: var(--space-2) 0; }
.field label { color: var(--color-text-muted); font-size: var(--text-1); }
.check { display: flex; gap: var(--space-2); align-items: flex-start; margin: var(--space-2) 0; }
.check label { font-size: var(--text-2); }
.pill { display: inline-block; border-radius: var(--radius-full); padding: 0 var(--space-2); font-size: var(--text-1); border: 1px solid var(--color-border); color: var(--color-text-muted); background: var(--color-surface-inset); white-space: nowrap; }
.pill.info { color: var(--color-accent); background: var(--color-accent-bg); border-color: var(--color-accent-bg); }
.pill.success { color: var(--color-success); background: var(--color-success-bg); border-color: var(--color-success-bg); }
.pill.warning { color: var(--color-warning); background: var(--color-warning-bg); border-color: var(--color-warning-bg); }
.pill.danger { color: var(--color-danger); background: var(--color-danger-bg); border-color: var(--color-danger-bg); }
.notice { border-left: 3px solid var(--color-accent); background: var(--color-accent-bg); padding: var(--space-2) var(--space-3); margin: var(--space-3) 0; font-size: var(--text-2); }
.notice.success { border-color: var(--color-success); background: var(--color-success-bg); }
.notice.warning { border-color: var(--color-warning); background: var(--color-warning-bg); }
.notice.danger { border-color: var(--color-danger); background: var(--color-danger-bg); }
.issues { color: var(--color-danger); margin: var(--space-2) 0; padding-left: var(--space-4); font-size: var(--text-2); }
.issues.muted { color: var(--color-text-muted); }
.steps { display: flex; gap: var(--space-2); flex-wrap: wrap; padding: 0; list-style: none; margin: 0 0 var(--space-4); }
.steps li { font-size: var(--text-1); color: var(--color-text-muted); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: var(--space-1) var(--space-2); }
.steps li[aria-current="step"] { color: var(--color-accent); border-color: var(--color-accent); background: var(--color-accent-bg); font-weight: var(--weight-emph); }
.mono { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: var(--text-1); word-break: break-all; }
.handoff { border-color: var(--color-accent); }
.handoff pre { background: var(--color-surface-inset); border: 1px solid var(--color-border); border-radius: var(--radius-1); padding: var(--space-3); font-size: var(--text-1); overflow-x: auto; }
.prewrap { white-space: pre-wrap; }
.flash-detail summary { font-size: var(--text-1); color: var(--color-text-muted); cursor: pointer; margin: 0 0 var(--space-1); }
.flash-detail p { margin: 0 0 var(--space-2); }
.timeline { list-style: none; padding: 0; margin: 0 0 var(--space-3); }
.timeline li { border-left: 2px solid var(--color-border); padding: 0 0 var(--space-2) var(--space-3); font-size: var(--text-2); }
.links { display: grid; gap: var(--space-2); }
.link-card { display: grid; gap: var(--space-1); border: 1px solid var(--color-border); border-radius: var(--radius-2); padding: var(--space-3); text-decoration: none; color: var(--color-text); background: var(--color-surface); }
.link-card:hover, .link-card:focus-visible { border-color: var(--color-accent); }
.link-title { font-weight: var(--weight-emph); font-size: var(--text-2); }
.link-desc { color: var(--color-text-muted); font-size: var(--text-1); }
.choice { display: grid; gap: var(--space-1); }
.trust { margin: var(--space-2) 0; padding-left: var(--space-4); }
.trust li { margin-bottom: var(--space-2); }
table td button, table td select { font-size: var(--text-1); padding: var(--space-1) var(--space-2); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
`;

function node(tag: string, cls = "", text = ""): HTMLElement {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

function add(parent: Node, ...children: Array<Node | string | null | undefined>): void {
  for (const child of children) {
    if (child === null || child === undefined) continue;
    parent.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
}

function pageHead(title: string, subtitle?: string): HTMLElement {
  const head = node("div", "page-head");
  const left = node("div");
  add(left, node("h1", "", title));
  if (subtitle) add(left, node("p", "muted", subtitle));
  const back = document.createElement("a");
  back.href = `#${BASE}`;
  back.className = "muted";
  back.textContent = "返回引导与管理";
  add(head, left, back);
  return head;
}

function defList(entries: Array<[string, Node | string]>): HTMLElement {
  const dl = node("dl", "kv");
  for (const [key, value] of entries) {
    add(dl, node("dt", "", key));
    const dd = node("dd");
    add(dd, value);
    dl.appendChild(dd);
  }
  return dl;
}

function field(labelText: string, control: HTMLElement): HTMLElement {
  const wrap = node("div", "field");
  const label = document.createElement("label");
  label.textContent = labelText;
  if (control.id) label.setAttribute("for", control.id);
  add(wrap, label, control);
  return wrap;
}

function textInput(type: string, value: string, id: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = type;
  input.value = value;
  input.id = id;
  return input;
}

function checkbox(id: string, labelText: string, checked: boolean): { wrap: HTMLElement; box: HTMLInputElement } {
  const wrap = node("div", "check");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.id = id;
  box.checked = checked;
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = labelText;
  add(wrap, box, label);
  return { wrap, box };
}

function button(
  label: string,
  onClick: () => void,
  opts: { secondary?: boolean; disabled?: boolean; title?: string } = {},
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  if (opts.secondary) btn.className = "secondary";
  if (opts.disabled) btn.disabled = true;
  if (opts.title) btn.title = opts.title;
  btn.addEventListener("click", onClick);
  return btn;
}

function table(headers: string[], rows: Array<Array<Node | string>>): HTMLElement {
  const t = node("table", "compact");
  const thead = node("thead");
  const headRow = node("tr");
  for (const header of headers) headRow.appendChild(node("th", "", header));
  thead.appendChild(headRow);
  t.appendChild(thead);
  const tbody = node("tbody");
  for (const row of rows) {
    const tr = node("tr");
    for (const cell of row) {
      const td = node("td");
      add(td, cell);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  t.appendChild(tbody);
  return t;
}

function pill(text: string, tone: Tone = "neutral"): HTMLElement {
  return node("span", `pill ${tone}`, text);
}

function notice(text: string, tone: "info" | "success" | "warning" | "danger" = "info"): HTMLElement {
  return node("p", `notice ${tone}`, text);
}

function flashBlock(flash: { text: string; tone: Tone; detail?: string } | null): HTMLElement | null {
  if (!flash) return null;
  const tone = flash.tone === "neutral" ? "info" : flash.tone;
  const box = node("div", "flash");
  add(box, notice(flash.text, tone));
  // A-3：机器串折叠在「技术细节」里，主文案只留一句人话 + 下一步。
  if (flash.detail && flash.detail.trim() !== "") {
    const details = document.createElement("details");
    details.className = "flash-detail";
    details.appendChild(node("summary", "", "技术细节"));
    details.appendChild(node("p", "mono prewrap", flash.detail));
    add(box, details);
  }
  return box;
}

function issuesBlock(issues: Array<{ field: string; message: string }>): HTMLElement | null {
  if (issues.length === 0) return null;
  const ul = node("ul", "issues");
  for (const item of issues) ul.appendChild(node("li", "", item.message));
  return ul;
}

/**
 * E-2：建号后的交付卡。目的只有一个——让"把课表发给同学"这条路真的走得通：
 * 同学必须能被告知「用户名 + 初始密码」，否则进不来，后面所有功能都白做。
 */
function handoffCard(handoff: { username: string; displayName: string }): HTMLElement {
  const card = node("section", "card handoff");
  add(card, node("h2", "", "把这行信息发给同学"));
  add(
    card,
    defList([
      ["用户名", node("span", "mono", handoff.username)],
      ["昵称", handoff.displayName],
      ["初始密码", "服务器统一固定密码（部署时的 FIXED_PASSWORD）"],
    ]),
  );
  add(
    card,
    node(
      "p",
      "muted",
      "客户端读不到密码明文（不落盘、不进同步通道），所以这里只给出口径。同学登不进来时，用下方「重置密码」把该账号恢复成默认密码，再核对服务器的 FIXED_PASSWORD。",
    ),
  );
  const text = buildHandoffText(handoff);
  const bar = node("div", "toolbar");
  add(bar, button("复制登录说明", () => void copyText(text, bar)));
  add(bar, button("复制用户名", () => void copyText(handoff.username, bar), { secondary: true }));
  add(card, bar);
  const pre = node("pre", "pi-pre prewrap", text);
  add(card, pre);
  return card;
}

/** 剪贴板写入 + 内联回执（不弹窗，避免打断）。 */
async function copyText(text: string, anchor: HTMLElement): Promise<void> {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    // WebView 未授予剪贴板权限时退回到选中文本，用户可 Ctrl+C。
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
  }
  const hint = node("span", "muted", ok ? "已复制到剪贴板" : "复制失败：请手动选中下方文本复制");
  anchor.appendChild(hint);
  window.setTimeout(() => hint.remove(), 4000);
}

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : "未知错误";
}

/** 读嵌套字符串字段（响应体 → 数据）。 */
function stringField(value: unknown, path: string[]): string {
  let cur: unknown = value;
  for (const key of path) {
    if (typeof cur !== "object" || cur === null) return "";
    cur = (cur as Record<string, unknown>)[key];
  }
  return typeof cur === "string" ? cur : "";
}
