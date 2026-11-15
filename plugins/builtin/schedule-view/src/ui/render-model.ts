// ADR-17 17.3 RenderModel（U0 契约骨架；实现由 U3.3 完成）。
// 只含显示级信息；不内嵌 entry 或任何完整业务实体；每次只构建 render.form 对应的当前形态。
import type {
  InstancePickerRM,
  MetaModel,
  NoticeModel,
  ScheduleActionId,
  ScheduleBodyRM,
  SchedulePageViewModel,
  SchedulePhase,
  ToolbarModel,
  UiForm,
} from "./viewmodel";

export interface PhaseModel {
  phase: SchedulePhase;
  title: string;
  detail: string;
  actionLabel: string | null;
  actionId: ScheduleActionId | null;
}

export interface RenderModel {
  form: UiForm;
  phase: PhaseModel;
  toolbar: ToolbarModel;
  meta: MetaModel;
  notices: NoticeModel[];
  body: ScheduleBodyRM | null;
  picker: InstancePickerRM | null;
}

function phaseModelOf(vm: SchedulePageViewModel): PhaseModel {
  switch (vm.phase) {
    case "ready":
      return { phase: "ready", title: "", detail: "", actionLabel: null, actionId: null };
    case "loading":
      return {
        phase: "loading",
        title: "正在加载课表",
        detail: "正在同步最新课程数据与作息配置。",
        actionLabel: null,
        actionId: null,
      };
    case "empty":
      return {
        phase: "empty",
        title: "本周没有课程",
        detail: "可以切换教学周查看其他安排，或前往导入页添加课程。",
        actionLabel: "去导入课表",
        actionId: "nav.time-config",
      };
    case "load-error": {
      const error = vm.notices.find((n) => n.level === "error");
      return {
        phase: "load-error",
        title: "课表加载失败",
        detail: error?.detail ?? error?.title ?? "数据无法读取，请刷新重试。",
        actionLabel: "刷新",
        actionId: "refresh",
      };
    }
    case "permission-error":
      return {
        phase: "permission-error",
        title: "无法查看该课表",
        detail: "该课表可能已被停用或你没有访问权限。",
        actionLabel: "回到我的课表",
        actionId: "nav.login",
      };
  }
}

export function toRenderModel(vm: SchedulePageViewModel): RenderModel {
  return {
    form: vm.render.form,
    phase: phaseModelOf(vm),
    toolbar: vm.toolbar,
    meta: vm.meta,
    notices: vm.notices,
    body: vm.body,
    // 多周实例选择由 shell 在「全部周」点击多周课程时挂载，VM/RM 不静默取 weeks[0]。
    picker: null,
  };
}
