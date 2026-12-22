// 운항 시간표 달력 (앞뒤 2주, 총 5주 / 일~토 7칸, 화살표로 한 주씩 이동)
// - 서버가 하루 한 번 받아 저장한 시간표(/api/flight-schedule)만 읽는다. 화살표를 눌러도 추가 호출은 없다
// - 시간표를 받지 못했거나 오늘 편이 0건이면 달력 전체를 숨긴다

const LOGOS = {
  "7C": "jpg/jeju.jpg",
  LJ: "jpg/jin.jpg",
  KE: "jpg/korean.jpg",
  RF: "jpg/aerok.jpg",
  OZ: "jpg/asiana.jpg",
  BX: "jpg/airbusan.jpg",
  TW: "jpg/tway.jpg",
  ZE: "jpg/estarjet.jpg",
  RS: "jpg/airseoul.jpg",
};
const DOW_LABELS = ["일", "월", "화", "수", "목", "금", "토"];

const panel = document.getElementById("schedulePanel");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatTime(t) {
  return `${t.slice(0, 2)}:${t.slice(2)}`;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function planeIcon(extraClass) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", extraClass);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", "M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z");
  svg.appendChild(path);
  return svg;
}

function ymd(iso) {
  return `${iso.slice(0, 4)}.${Number(iso.slice(5, 7))}.${Number(iso.slice(8, 10))}`;
}

function md(iso) {
  return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
}

function render(data, weekIdx) {
  const table = document.getElementById("schTable");
  table.textContent = "";

  const colgroup = el("colgroup");
  colgroup.appendChild(el("col", "col-origin"));
  colgroup.appendChild(el("col", "col-airline"));
  colgroup.appendChild(el("col", "col-time"));
  for (let i = 0; i < 7; i += 1) colgroup.appendChild(el("col"));
  table.appendChild(colgroup);

  const base = weekIdx * 7;
  const days = data.days.slice(base, base + 7);

  const thead = el("thead");
  const headRow = el("tr");
  headRow.appendChild(el("th", "", "출발지"));
  headRow.appendChild(el("th", "", "항공사"));
  headRow.appendChild(el("th", "", "출발"));
  days.forEach((iso, i) => {
    const idx = base + i;
    const th = el("th");
    if (idx === data.todayIndex) th.className = "is-today";
    else if (idx < data.todayIndex) th.className = "is-past";
    th.appendChild(el("span", "sch-dow", DOW_LABELS[i]));
    th.appendChild(document.createTextNode(md(iso)));
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = el("tbody");
  let i = 0;
  while (i < data.rows.length) {
    const origin = data.rows[i].origin;
    let span = 0;
    while (i + span < data.rows.length && data.rows[i + span].origin === origin) span += 1;

    for (let k = 0; k < span; k += 1) {
      const row = data.rows[i + k];
      const tr = el("tr");
      if (k === 0 && i > 0) tr.className = "sch-group-start";
      else if (k === 0) tr.className = "";

      if (k === 0) {
        const originCell = el("td", "sch-origin", row.originName);
        originCell.rowSpan = span;
        tr.appendChild(originCell);
      }

      const airlineCell = el("td", "sch-airline");
      const wrap = el("span", "sch-airline-wrap");
      if (LOGOS[row.airlineCode]) {
        const img = el("img", "sch-logo");
        img.src = LOGOS[row.airlineCode];
        img.alt = "";
        img.addEventListener("error", () => {
          img.style.display = "none";
        });
        wrap.appendChild(img);
      }
      wrap.appendChild(el("span", "sch-airline-name", row.airline));
      airlineCell.appendChild(wrap);
      tr.appendChild(airlineCell);

      tr.appendChild(el("td", "sch-time", formatTime(row.time)));

      for (let d = 0; d < 7; d += 1) {
        const idx = base + d;
        const td = el("td");
        if (idx === data.todayIndex) td.className = "is-today";
        else if (idx < data.todayIndex) td.className = "is-past";
        if (row.cells[idx] === "1") {
          const dot = el("span", "sch-dot");
          dot.setAttribute("aria-label", "운항");
          dot.appendChild(planeIcon("sch-plane"));
          td.appendChild(dot);
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    i += span;
  }
  table.appendChild(tbody);

  document.getElementById("schRange").textContent = `${ymd(days[0])} ~ ${ymd(days[6])}`;
  document.getElementById("schPrev").disabled = weekIdx <= 0;
  document.getElementById("schNext").disabled = weekIdx >= Math.floor(data.days.length / 7) - 1;
}

async function init() {
  if (!panel) return;
  try {
    const res = await fetch("/api/flight-schedule");
    if (!res.ok) return;
    const data = await res.json();
    if (!data || !data.ok || !Array.isArray(data.rows) || data.rows.length === 0) return;
    if (!Number.isInteger(data.todayIndex) || data.todayIndex < 0) return;

    const weeks = Math.floor(data.days.length / 7);
    let weekIdx = Math.min(weeks - 1, Math.floor(data.todayIndex / 7));

    document.getElementById("schPrev").addEventListener("click", () => {
      if (weekIdx > 0) {
        weekIdx -= 1;
        render(data, weekIdx);
      }
    });
    document.getElementById("schNext").addEventListener("click", () => {
      if (weekIdx < weeks - 1) {
        weekIdx += 1;
        render(data, weekIdx);
      }
    });

    render(data, weekIdx);
    panel.hidden = false;
  } catch {
    // 시간표를 못 불러오면 달력은 숨긴 채로 둔다
  }
}

init();
