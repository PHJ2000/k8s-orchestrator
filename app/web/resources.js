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
    if (
      !Number.isInteger(next.replicas) ||
      next.replicas < 0 ||
      next.replicas > maxReplicas ||
      !Object.hasOwn(profiles, next.profile)
    ) {
      throw new RangeError("복제본 수와 자원 크기를 확인하세요.");
    }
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

export function forecastCsv(data, result) {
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
    ]),
  ]);
}

export function showForecast(data, selected, { modal, download }) {
  // No review ticket, storage or API. Closing the modal discards the drafts.
  const specs = new Map(
    data.items
      .filter((item) => item.current)
      .map((item) => [item.name, item.current]),
  );
  const edits = new Map();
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
    <p class="notice">배포를 바꿔 가며 여러 설정을 비교하세요. 서버에는 적용되지 않으며 창을 닫으면 계획이 사라집니다.</p>
    <label>계산할 배포<select id="targetName">${[...specs.keys()].map((name) => `<option value="${h(name)}">${h(name)}</option>`).join("")}</select></label>
    <div class="forecast-fields">
      <label>복제본 수<input id="targetCount" required type="number" min="0" max="${data.maxReplicas}" step="1" aria-describedby="targetInfo"></label>
      <label>복제본당 자원 요청<select id="targetSize">${profileOptions(data.profiles)}</select></label>
    </div>
    <p class="muted" id="targetInfo"></p>
    <div id="totals" role="status" aria-atomic="true"></div>
    <p class="minor muted">목표 복제본 기준입니다. 실제 사용량, 교체 중 추가 자원과 노드 여유는 포함하지 않습니다.</p>
    <div class="dialog-end"><button class="flat" id="clearPlan">모두 초기화</button><button id="cancel">닫기</button>
    <button class="primary" id="savePlan">${icon("download")}계획 CSV</button></div></div>`,
  );
  const field = (id) => document.getElementById(id);
  const name = field("targetName"),
    count = field("targetCount"),
    size = field("targetSize"),
    totals = field("totals"),
    save = field("savePlan");
  const recalculate = () => {
    const next = { replicas: count.valueAsNumber, profile: size.value };
    const current = specs.get(name.value);
    const invalid = !count.validity.valid;
    name.disabled = save.disabled = invalid;
    count.setAttribute("aria-invalid", String(invalid));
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
    const plan = forecast(data, edits);
    totals.innerHTML = resourceTable(
      `관리 대상 합계 · ${edits.size}개 변경`,
      plan.before,
      plan.after,
    );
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
  name.value = specs.has(selected) ? selected : specs.keys().next().value;
  name.onchange = select;
  count.oninput = size.onchange = recalculate;
  field("clearPlan").onclick = () => {
    edits.clear();
    for (const opt of name.options) opt.textContent = opt.value;
    select();
  };
  save.onclick = () =>
    download(
      "naru-plan.csv",
      forecastCsv(data, forecast(data, edits)),
      "text/csv;charset=utf-8",
    );
  select();
}
