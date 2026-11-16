// 登录表单（/login 与未登录时的设置页共用同一份实现，避免两套登录界面）。
import { host } from "../host";
import { navigate } from "../router";
import * as states from "../ui/states";
import { classifyError } from "../errors";
import { button, el, field, input, pageHead, routeLink } from "../ui/kit";

export interface LoginFormOptions {
  /** 未登录的设置页里补一句：登录后本页会出现账号、作息与连接设置。 */
  hint?: string;
  /** 已在目标页面时直接重渲染；默认跳到设置页。 */
  onSuccess?: () => void;
}

export function renderLoginForm(options: LoginFormOptions = {}): HTMLElement {
  const root = el("div", "login-form-wrap");
  root.appendChild(pageHead("登录、设置和账号管理"));
  root.appendChild(
    el(
      "p",
      "k-meta",
      options.hint ?? "账号由管理员创建，自己不能注册；登录后可以查看课表、上传课表并参与感想留言",
    ),
  );

  const form = el("form", "settings-form");
  const username = input("用户名");
  username.required = true;
  username.autocomplete = "username";
  const password = input("固定密码");
  password.type = "password";
  password.required = true;
  password.autocomplete = "current-password";
  form.append(field("用户名", username), field("固定密码", password));

  const submit = button("登录", { kind: "primary" });
  submit.type = "submit";
  form.appendChild(submit);
  root.appendChild(form);

  const box = el("div", "k-state-slot");
  root.appendChild(box);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    states.renderLoading(box, "登录中");
    host
      .sessionLogin(username.value, password.value)
      .then(() => {
        if (options.onSuccess) options.onSuccess();
        else navigate("/settings");
      })
      .catch((error) => {
        const h = classifyError(error);
        states.renderError(box, { what: h.title, why: h.next, action: "重试" });
      });
  });

  root.appendChild(routeLink("先看使用说明", "/manual"));
  return root;
}
