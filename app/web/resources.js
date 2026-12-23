import {
  compareBudget,
  parseBudgets,
  saveDraft,
  readDraft,
  validateTarget,
  fileLimit,
} from "./plan-file.js";
import { capacity, renderCapacity } from "./capacity.js";
import { csvText, dateTime, h, icon, sizes } from "./display.js";

// Keep the server's PROFILE tuple order for calculations, previews and exports.
const metrics = [
  "CPU 요청 (m)",
  "메모리 요청 (MiB)",
  "CPU 한도 (m)",
  "메모리 한도 (MiB)",
];
const zero = () => metrics.map(() => 0);
export function allocation(profiles, spec) {
  return spec
    ? profiles[spec.profile].map((unit) => unit * spec.replicas)
    : zero();
}

export function profileText(profiles, size) {
  const [cpu, mem] = profiles[size];
  return sizes[size] + " · " + cpu + "m / " + mem + " MiB";
}

export function profileOptions(profiles, selected) {
  return Object.keys(sizes)
    .map(
      (key) =>
        `<option value="${key}"${selected === key ? " selected" : ""}>${profileText(profiles, key)}</option>`,
    )
    .join("");
}

export function resourceTable(title, before, after) {
  const rows = metrics.map((label, i) => {
    const delta = after[i] - before[i];
    return `<tr><th scope="row">${label}</th><td>${before[i]}</td>
      <td>${after[i]}</td><td${delta ? ' class="changed"' : ""}>${delta > 0 ? "+" : ""}${delta}</td></tr>`;
  });
  return `<table class="resource-table"><caption>${h(title)}</caption>
    <thead><tr><th scope="col">항목</th><th scope="col">현재</th><th scope="col">계획</th><th scope="col">증감</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table>`;
}

export function forecast(
  { items, profiles, maxReplicas },
  overrides = new Map(),
) {
  const before = zero(),
    after = zero(),
    rows = [];
  for (const { name, current } of items) {
    if (!current) continue;
    const next = overrides.get(name) ?? current;
    validateTarget({ profiles, maxReplicas }, next);
    const from = allocation(profiles, current),
      to = allocation(profiles, next);
    metrics.forEach((_, i) => {
      before[i] += from[i];
      after[i] += to[i];
    });
    rows.push({ name, current, next, from, to });
  }
  return { rows, before, after, excluded: items.length - rows.length };
}

export function forecastCsv(data, result, budgets = [null, null]) {
  const include = budgets.some((n) => n != null);
  const balance = compareBudget(result, budgets);
  const values = (spec, amounts) => [spec?.replicas, spec?.profile, ...amounts];
  return csvText([
    [
      "조회 시각 UTC",
      "네임스페이스",
      "계산 제외 수",
      "대상",
      ...["현재", "계획"].flatMap((when) =>
        ["복제본 수", "자원 크기", ...metrics].map((k) => when + " " + k),
      ),
      ...(include
        ? [
            "CPU 예산 (m)",
            "메모리 예산 (MiB)",
            "CPU 잔여 (m)",
            "메모리 잔여 (MiB)",
          ]
        : []),
    ],
    ...[
      ...result.rows,
      { name: "합계", from: result.before, to: result.after },
    ].map(({ name, current, next, from, to }) => [
      data.at,
      data.namespace,
      result.excluded,
      name,
      ...values(current, from),
      ...values(next, to),
      ...(include
        ? current
          ? ["", "", "", ""]
          : [...budgets, ...balance]
        : []),
    ]),
  ]);
}

export function showForecast(data, selected, { modal, download }) {
  // These edits never become review tickets or cluster requests.
  const specs = new Map(
    data.items
      .filter((item) => item.current)
      .map((item) => [item.name, item.current]),
  );
  let edits = new Map();
  const summary = `<p class="muted hint">${h(data.namespace)} · ${dateTime(data.at)} 조회 · 전체 목록 중
    나루 관리 ${specs.size}개 / 계산 제외 ${data.items.length - specs.size}개</p>`;
  if (!specs.size) {
    modal(
      "자원 계획",
      summary +
        '<p>계산 가능한 배포가 없습니다.</p><div class="dialog-end"><button id="cancel">닫기</button></div>',
    );
    return;
  }
  modal(
    "자원 계획",
    summary +
      `<div class="forecast">
    <p class="notice">비교용 계획입니다. 창을 닫기 전에 이어서 볼 계획은 JSON으로 저장하세요. 서버로 보내지 않습니다.</p>
    <label>계산할 배포<select id="targetName">${[...specs.keys()].map((name) => `<option value="${h(name)}">${h(name)}</option>`).join("")}</select></label>
    <div class="forecast-fields">
      <label>복제본 수<input id="targetCount" required type="number" min="0" max="${data.maxReplicas}" step="1" aria-describedby="targetInfo"></label>
      <label>복제본당 자원 요청<select id="targetSize">${profileOptions(data.profiles)}</select></label>
    </div>
    <p class="muted" id="targetInfo"></p>
    <div class="forecast-fields budgets">
      <label>CPU 요청 예산 (m)<input id="cpuBudget" type="number" min="0" step="1" placeholder="선택"></label>
      <label>메모리 요청 예산 (MiB)<input id="memBudget" type="number" min="0" step="1" placeholder="선택"></label>
    </div>
    <div id="totals" role="status" aria-atomic="true"></div>
    <section id="capacity" class="capacity" aria-label="예산별 최대 복제본 수" hidden></section>
    <p class="minor muted">목표 복제본 기준입니다. 실제 사용량, 교체 중 추가 자원과 노드 여유는 포함하지 않습니다.</p>
    <div class="forecast-files">
      <input type="file" id="draftFile" accept=".json,application/json" hidden>
      <button id="pickDraft">계획 불러오기</button>
      <button id="saveDraft">계획 JSON 저장</button>
    </div>
    <p id="draftMessage" class="muted" role="status"></p>
    <section id="proposed" class="proposed" hidden aria-label="불러온 계획 미리보기"></section>
    <div class="dialog-end"><button class="flat" id="clearPlan">모두 초기화</button><button id="cancel">닫기</button>
    <button class="primary" id="savePlan">${icon("download")}계획 CSV</button></div></div>`,
  );
  const field = (id) => document.getElementById(id);
  const name = field("targetName"),
    count = field("targetCount"),
    size = field("targetSize"),
    totals = field("totals"),
    save = field("savePlan");
  const caps = [field("cpuBudget"), field("memBudget")];
  const draft = field("saveDraft"),
    file = field("draftFile");
  const proposed = field("proposed"),
    message = field("draftMessage");
  let revision = 0;
  function forgetPending() {
    revision++;
    proposed.hidden = true;
    proposed.replaceChildren();
    message.textContent = "";
    message.classList.remove("alert");
  }
  function budgets() {
    return parseBudgets(
      caps.map((input) =>
        input.validity.badInput || input.value ? input.valueAsNumber : null,
      ),
    );
  }
  function render(plan, limits, changes) {
    const notes = compareBudget(plan, limits).map((v, i) => {
      if (v === null) return "";
      const text = (i ? "메모리 " : "CPU ") + Math.abs(v) + (i ? " MiB" : "m");
      return `<span class="${v < 0 ? "over" : ""}">${text} ${v < 0 ? "초과" : "남음"} (예산 ${limits[i]})</span>`;
    });
    return (
      resourceTable(
        `관리 대상 합계 · ${changes}개 변경`,
        plan.before,
        plan.after,
      ) + `<div class="balances">${notes.join("")}</div>`
    );
  }
  const panel = field("capacity");
  const recalculate = () => {
    forgetPending();
    panel.hidden = true;
    panel.replaceChildren();
    const next = { replicas: count.valueAsNumber, profile: size.value };
    const current = specs.get(name.value);
    const invalid = !count.validity.valid;
    name.disabled = invalid;
    count.setAttribute("aria-invalid", String(invalid));
    save.disabled = draft.disabled = true;
    if (invalid) {
      totals.textContent = `복제본 수를 0~${data.maxReplicas} 사이의 정수로 입력하세요.`;
      return;
    }
    const changed =
      current.replicas !== next.replicas || current.profile !== next.profile;
    if (changed) edits.set(name.value, next);
    else edits.delete(name.value);
    name.selectedOptions[0].textContent =
      name.value + (changed ? " · 변경" : "");
    try {
      const plan = forecast(data, edits);
      const limits = budgets();
      totals.innerHTML = render(plan, limits, edits.size);
      const result = capacity(data, plan, name.value, limits);
      if (result) {
        panel.innerHTML = renderCapacity(name.value, result);
        panel.hidden = false;
        for (const option of result.options) {
          if (!option.replicas) continue;
          panel.querySelector(`[data-capacity="${option.profile}"]`).onclick =
            () => {
              size.value = option.profile;
              count.value = option.replicas;
              recalculate();
              count.focus();
            };
        }
      }
      save.disabled = draft.disabled = false;
    } catch (error) {
      totals.textContent = error.message;
    }
  };
  const select = () => {
    const current = specs.get(name.value),
      next = edits.get(name.value) ?? current;
    count.value = next.replicas;
    size.value = next.profile;
    field("targetInfo").textContent =
      `현재 설정 · ${current.replicas}개 · ${profileText(data.profiles, current.profile)}`;
    recalculate();
  };
  function replace(next, limits) {
    edits = next;
    caps.forEach((input, i) => (input.value = limits[i] ?? ""));
    for (const opt of name.options)
      opt.textContent = opt.value + (edits.has(opt.value) ? " · 변경" : "");
    if (edits.size) name.value = edits.keys().next().value;
    select();
  }
  name.value = specs.has(selected) ? selected : specs.keys().next().value;
  name.onchange = select;
  for (const cap of caps) cap.oninput = recalculate;
  count.oninput = size.onchange = recalculate;
  field("clearPlan").onclick = () => replace(new Map(), [null, null]);
  save.onclick = () =>
    download(
      "naru-plan.csv",
      forecastCsv(data, forecast(data, edits), budgets()),
      "text/csv;charset=utf-8",
    );
  draft.onclick = () =>
    download(
      "naru-plan.json",
      saveDraft(data, edits, budgets()),
      "application/json",
    );
  field("pickDraft").onclick = () => file.click();
  file.onchange = async () => {
    const source = file.files?.[0];
    file.value = "";
    if (!source) return;
    forgetPending();
    const ticket = revision;
    try {
      if (source.size > fileLimit)
        throw Error("256 KiB 이하의 계획 파일을 선택하세요.");
      const text = await source.text();
      if (ticket !== revision || !file.isConnected) return;
      const incoming = readDraft(data, text);
      const preview = forecast(data, incoming.edits);
      const targets = preview.rows
        .filter((r) => incoming.edits.has(r.name))
        .map(
          ({ name, next }) =>
            `<li>${h(name)} · ${next.replicas}개 · ${h(profileText(data.profiles, next.profile))}</li>`,
        );
      proposed.innerHTML = `<h3 tabindex="-1">불러온 계획 미리보기</h3>
        <p>${h(new Date(incoming.at).toLocaleString("ko-KR"))} 기준 · 현재 작성 중인 계획만 교체합니다.</p>
        ${render(preview, incoming.budgets, incoming.edits.size)}
        ${targets.length ? `<ul>${targets.join("")}</ul>` : ""}
        <div class="dialog-end"><button id="keepPlan">현재 계획 유지</button><button id="useDraft" class="primary">이 계획으로 교체</button></div>`;
      proposed.hidden = false;
      field("keepPlan").onclick = () => {
        forgetPending();
        field("pickDraft").focus();
      };
      field("useDraft").onclick = () => {
        replace(incoming.edits, incoming.budgets);
        message.textContent =
          "비교할 계획을 불러왔습니다. 실제 배포에는 영향이 없습니다.";
        name.focus();
      };
      proposed.querySelector("h3").focus();
    } catch (error) {
      if (ticket !== revision || !file.isConnected) return;
      message.classList.add("alert");
      message.textContent = error.message;
      message.scrollIntoView({ block: "nearest" });
    }
  };
  select();
}
