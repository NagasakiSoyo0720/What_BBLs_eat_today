// 深入了解 WBET（6.6）：FAQ 体裁，只讲定位、边界与数据去向。
// 连续正文 625～740px；问题之间用 1px 线分隔；无 CTA、无能力卡片。

import { ABOUT_ITEMS } from "../content/about";
import { el, pageHead } from "../ui/kit";

export function renderAboutPage(): HTMLElement {
  const root = el("div", "prose");
  root.appendChild(pageHead("深入了解 WBET"));
  const list = el("div", "about-list");
  for (const item of ABOUT_ITEMS) {
    const block = el("section", "about-item");
    block.appendChild(el("h2", "about-question", item.question));
    block.appendChild(el("p", "", item.answer));
    list.appendChild(block);
  }
  root.appendChild(list);
  return root;
}
