// 使用说明（6.5）：章节索引 + 625～740px 正文栏；条件 → 对策 → 页面指向；
// 末尾附决策树。不写逐点击教程，不重复功能页里的全部按钮。

import { MANUAL_SECTIONS, DECISION_TREE } from "../content/manual";
import { el, pageHead, routeLink } from "../ui/kit";

function scrollToSection(id: string): void {
  const target = document.getElementById(id);
  target?.scrollIntoView({ block: "start", behavior: "smooth" });
  target?.focus({ preventScroll: true });
}

export function renderManualPage(): HTMLElement {
  const root = el("div", "prose");
  root.appendChild(pageHead("使用说明"));

  root.appendChild(
    el("p", "", "每条先写当前条件，再写会看到的结果或可以采取的对策；完整流程只在需要时展开"),
  );

  const index = el("nav", "manual-index");
  index.setAttribute("aria-label", "章节索引");
  const list = el("ol", "manual-index-list");
  for (const section of MANUAL_SECTIONS) {
    const li = document.createElement("li");
    const btn = el("button", "k-link", section.title) as HTMLButtonElement;
    btn.type = "button";
    btn.addEventListener("click", () => scrollToSection(section.id));
    li.appendChild(btn);
    list.appendChild(li);
  }
  index.appendChild(list);
  root.appendChild(index);

  for (const section of MANUAL_SECTIONS) {
    const sec = el("section", "manual-section");
    sec.id = section.id;
    const title = el("h2", "", section.title);
    title.tabIndex = -1;
    sec.appendChild(title);
    for (const entry of section.entries) {
      const item = el("div", "manual-entry");
      item.appendChild(el("p", "manual-condition", entry.condition));
      item.appendChild(el("p", "manual-response", entry.response));
      if (entry.link) item.appendChild(routeLink(entry.link.label, entry.link.path));
      sec.appendChild(item);
    }
    root.appendChild(sec);
  }

  const tree = el("section", "manual-section");
  const treeTitle = el("h2", "", "决策树");
  treeTitle.tabIndex = -1;
  tree.appendChild(treeTitle);
  tree.appendChild(el("p", "", "按当前处境找到应当去的那一页"));
  const table = el("table", "k-table manual-tree") as HTMLTableElement;
  const thead = document.createElement("thead");
  const htr = document.createElement("tr");
  htr.append(el("th", "", "当前处境"), el("th", "", "去哪一页"));
  thead.appendChild(htr);
  const tbody = document.createElement("tbody");
  for (const row of DECISION_TREE) {
    const tr = document.createElement("tr");
    tr.appendChild(el("td", "", row.condition));
    const td = document.createElement("td");
    td.appendChild(routeLink(row.target, row.path));
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  tree.appendChild(table);
  root.appendChild(tree);
  return root;
}
