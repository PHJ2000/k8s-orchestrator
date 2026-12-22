import {
  h,
  icon,
  states,
  kinds,
  sizes,
  dateTime,
  inScope,
  filterItems,
  badge,
  chip,
  shortImage,
  verificationPanel,
} from "./display.js";

const views = [
  ["all", "전체 배포", "layers"],
  ["ready", "정상", "check"],
  ["rolling", "배포 중", "cycle"],
  ["blocked", "확인 필요", "warn"],
  ["other", "중지·기타", "stop"],
];
const countSize = 10;
export function metricsHtml(items, scope) {
  return views
    .map(([id, label, ic]) => {
      const count = items.filter((x) => inScope(id, x.phase)).length;
      return (
        '<button data-scope="' +
        id +
        '" aria-pressed="' +
        (scope === id) +
        '"><span><small>' +
        label +
        "</small><b>" +
        count +
        '</b></span><i class="' +
        id +
        '">' +
        icon(ic) +
        "</i></button>"
      );
    })
    .join("");
}
export function deploymentPage(
  all,
  scope,
  query,
  pageNo,
  selected,
  prefer = "",
) {
  const items = filterItems(all, scope, query);
  const idx = items.findIndex((it) => it.name === prefer);
  if (idx >= 0) pageNo = Math.floor(idx / countSize);
  const max = Math.max(1, Math.ceil(items.length / countSize));
  pageNo = Math.min(Math.max(0, pageNo), max - 1);
  const start = countSize * pageNo;
  const rows = items.slice(start, start + countSize);
  if (idx >= 0) selected = prefer;
  else if (!rows.some((it) => it.name === selected))
    selected = rows[0]?.name || "";

  return {
    rows,
    start,
    total: items.length,
    max,
    page: pageNo,
    selection: selected,
  };
}

export function rowsHtml(rows, selected) {
  return rows
    .map(
      (it) =>
        '<button class="slot row" data-row="' +
        h(it.name) +
        '" aria-pressed="' +
        (it.name === selected) +
        '">' +
        '<span class="id"><span class="cube">' +
        icon("box") +
        '</span><span class="cut"><b>' +
        h(it.name) +
        "</b><small>" +
        h(shortImage(it.image)) +
        "</small></span></span>" +
        badge(it) +
        '<span class="ready-count">' +
        it.ready +
        " / " +
        it.replicas +
        '<progress aria-hidden="true" max="' +
        Math.max(it.replicas, 1) +
        '" value="' +
        Math.min(it.ready, it.replicas) +
        '"></progress></span><span class="gen">#' +
        it.generation +
        "</span>" +
        icon("next") +
        "</button>",
    )
    .join("");
}
export function profileText(profiles, size) {
  const [cpu, mem] = profiles[size];
  return sizes[size] + " · " + cpu + "m / " + mem + " MiB";
}
export function detailHtml(data, detail) {
  const it = detail.item,
    cur = it.current;
  const mutable = cur && data.mode !== "read";
  const rows = detail.history.slice(0, 2);
  const info = [
    ["생성 시각", dateTime(it.created)],
    ["세대", it.observed + " / " + it.generation + " 확인"],
  ];
  if (cur)
    info.unshift(
      ["TCP 포트", cur.port],
      ["자원 요청", profileText(data.profiles, cur.profile)],
    );
  else info.unshift(["컨테이너", it.count + "개"]);
  const hint =
    it.phase === "blocked" && data.mode === "demo"
      ? "연습용 지연 사례입니다. 버전이나 크기를 바꿔 다시 진행해 보세요."
      : states[it.phase][1];
  const actions = mutable
    ? '<button class="primary" id="edit">' + icon("edit") + "설정 변경</button>"
    : "";
  return (
    '<button class="flat" id="back">' +
    icon("prev") +
    "목록으로</button>" +
    '<div class="side-title"><div><p class="muted mono">DEPLOYMENT</p><h2>' +
    h(it.name) +
    "</h2></div>" +
    badge(it) +
    "</div>" +
    '<p class="description ' +
    (it.phase === "blocked" ? "alert" : "") +
    '">' +
    hint +
    "</p>" +
    '<dl class="fields"><div class="image"><dt>이미지' +
    (it.count > 1 ? " · 첫 컨테이너" : "") +
    "</dt><dd>" +
    h(it.image) +
    "</dd></div>" +
    info
      .map(([a, b]) => "<div><dt>" + a + "</dt><dd>" + h(b) + "</dd></div>")
      .join("") +
    "</dl>" +
    '<div class="stage">' +
    [
      ["목표", it.replicas],
      ["새 버전", it.updated],
      ["사용 가능", it.available_replicas],
    ]
      .map(([k, v]) => "<div>" + k + "<b>" + v + "</b></div>")
      .join("") +
    "</div>" +
    verificationPanel(detail.verification) +
    (cur
      ? '<div class="actions">' +
        actions +
        '<button id="yaml">YAML 보기</button></div>'
      : '<p class="muted minor">다른 도구가 관리하거나 나루의 실행 조건과 달라 조회만 가능합니다.</p>') +
    (mutable
      ? '<div class="card-actions mini">' +
        (detail.previous
          ? '<button class="flat" id="undo">' +
            icon("undo") +
            "이전 설정 복원</button>"
          : "<span></span>") +
        '<button class="flat danger-link" id="remove">' +
        icon("trash") +
        "삭제</button></div>"
      : "") +
    '<div class="side-log"><h3>최근 변경</h3>' +
    (rows.length
      ? rows
          .map(
            (r) =>
              '<div class="minor"><span>' +
              kinds[r.action] +
              " · " +
              dateTime(r.created) +
              "</span>" +
              chip(r) +
              "</div>",
          )
          .join("") +
        '<button id="logLink" class="mini flat">기록 전체 보기 ' +
        icon("next") +
        "</button>"
      : '<p class="minor muted">이 작업대에서 요청한 변경이 없습니다.</p>') +
    "</div>"
  );
}
