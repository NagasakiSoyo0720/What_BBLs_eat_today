// 首页（6.1）：主区只有 wordmark、中文副名、版画与全局状态带；零 CTA。
// 全称只出现一次，与版画共左轴；版画是版面构件，不进无障碍阅读顺序。

const ART = "assets/hermes/statuette.webp";

export function renderHome(): HTMLElement {
  const field = document.createElement("div");
  field.className = "home-field";

  const copy = document.createElement("div");
  copy.className = "home-copy";
  const wordmark = document.createElement("h1");
  wordmark.className = "home-wordmark";
  wordmark.textContent = "What BBLs eat today";
  const sub = document.createElement("p");
  sub.className = "home-sub";
  sub.textContent = "基于课表比对系统的 BBL 团建平台";
  copy.append(wordmark, sub);

  const art = document.createElement("div");
  art.className = "home-art";
  art.setAttribute("aria-hidden", "true");
  const img = document.createElement("img");
  img.src = ART;
  img.alt = "";
  img.decoding = "async";
  art.appendChild(img);

  field.append(copy, art);
  return field;
}
