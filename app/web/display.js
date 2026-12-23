export const h = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const shapes = {
  stop: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM9 9h6v6H9z",
  box: "M3 7 12 2l9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2 6 6 6",
  next: "m9 5 7 7-7 7",
  prev: "m15 5-7 7 7 7",
  plus: "M12 5v14M5 12h14",
  close: "m6 6 12 12M6 18 18 6",
  layers: "m12 2 10 5-10 5L2 7 12 2Zm-10 10 10 5 10-5M2 17l10 5 10-5",
  lock: "M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3m-4 4v3",
  info: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM12 11v6M12 7v.5",
  check: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM7 12l3 3 7-7",
  refresh: "M20 5v6h-6m6 0A8 8 0 1 0 19 16",
  cycle:
    "M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 14-4l3 5m-1 5a8.5 8.5 0 0 1-14 4l-3-5",
  warn: "M12 3 2 21h20L12 3ZM12 10v4m0 3v.1",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6",
  undo: "M3 4v7h7M3 11a9 9 0 1 1 4 9",
  edit: "m4 16 13-13 4 4L8 20l-5 1 1-5ZM14 6l4 4",
  trash: "M4 6h16M6 6l1 15h10l1-15M9 5V3h6v2M10 10v7m4-7v7",
};
export const icon = (name) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  shapes[name] +
  '"/></svg>';
export const states = {
  ready: ["정상", "새 버전의 모든 복제본을 사용할 수 있습니다."],
  pending: ["반영 대기", "컨트롤러가 최신 세대를 확인하기 전입니다."],
  rolling: [
    "배포 중",
    "복제본이 새 설정으로 바뀌고 있습니다. 새 버전 수와 사용 가능 수를 확인하세요.",
  ],
  stopped: [
    "중지",
    "목표가 0개입니다. 설정에서 복제본 수를 늘리면 다시 시작합니다.",
  ],
  blocked: [
    "확인 필요",
    "진행 제한 시간을 넘겼거나 복제본 생성에 문제가 있습니다. 배포 이벤트와 실행 환경을 확인하세요.",
  ],
  paused: [
    "일시 정지",
    "진행이 일시 정지된 배포입니다. 원래 관리 도구에서 상태를 확인하세요.",
  ],
  deleting: [
    "삭제 중",
    "삭제가 요청되었습니다. 이름을 재사용하기 전에 목록에서 사라지는지 확인하세요.",
  ],
};
export const kinds = {
  create: "생성",
  update: "수정",
  delete: "삭제",
  rollback: "이전 설정 복원",
  reset: "연습 초기화",
};
export const outcomes = {
  accepted: "요청 수락",
  rejected: "거절",
  unknown: "결과 미확인",
  sent: "요청 기록",
};
export const sizes = { small: "작게", medium: "보통", large: "크게" };
export const dateTime = (when, day = true) =>
  when
    ? new Date(when).toLocaleString("ko-KR", {
        month: day ? "2-digit" : undefined,
        day: day ? "2-digit" : undefined,
        hour: "2-digit",
        minute: "2-digit",
        second: day ? undefined : "2-digit",
        hour12: false,
      })
    : "—";
export const inScope = (group, phase) =>
  group === "all" ||
  group === phase ||
  (group === "rolling" && phase === "pending") ||
  (group === "other" && ["paused", "stopped", "deleting"].includes(phase));
export const filterItems = (items, scope, query) => {
  const q = query.toLowerCase().trim();
  return items.filter(
    (it) =>
      inScope(scope, it.phase) &&
      (it.name + " " + it.image).toLowerCase().includes(q),
  );
};
export const badge = (it) =>
  '<span class="pill ' + it.phase + '">' + states[it.phase][0] + "</span>";
export const chip = (it) =>
  '<span class="pill ' +
  (it.result === "accepted" ? "ready" : it.result) +
  '">' +
  outcomes[it.result] +
  "</span>";
export const shortImage = (img) =>
  img.includes("@sha256:")
    ? "sha256:" + img.split("@sha256:").at(-1).slice(0, 12)
    : img.split("/").at(-1).split(":").at(-1);
export function verificationPanel(record) {
  if (!record) return "";
  const note = {
    ready: "검토한 설정과 일치하며 모든 복제본을 사용할 수 있습니다.",
    stopped: "검토한 설정과 일치하며 복제본이 0개입니다.",
    replaced:
      "같은 이름으로 다른 배포가 만들어졌습니다. 이전 기록과 구분하세요.",
    changed: "세대 또는 실행 설정이 달라졌습니다. 현재 명세를 확인하세요.",
    legacy: "이전 기록에 적용 세대 정보가 없어 완료 여부를 대조할 수 없습니다.",
    unknown:
      "요청 결과가 불분명합니다. 다시 적용하기 전에 클러스터와 대조하세요.",
    blocked: "배포가 중단되었습니다. 이전 설정 복원 가능 여부를 확인하세요.",
    pending: "요청이 수락되었습니다. 컨트롤러가 새 세대를 확인하기 전입니다.",
    rolling: "설정이 일치합니다. 새 복제본이 준비되는 중입니다.",
    deleting: "삭제 진행 중입니다. 목록에서 사라지는지 확인하세요.",
    paused: "현재 배포가 일시 정지되었습니다.",
  }[record.result];
  const generation =
    record.generation == null ? "" : " · 요청 세대 " + record.generation;
  const ok = ["ready", "stopped"].includes(record.result);
  return (
    '<div id="verification" role="status" class="verification' +
    (ok ? " complete" : "") +
    '">' +
    "<strong>최근 요청 대조 · " +
    h(kinds[record.action]) +
    " #" +
    h(record.id) +
    h(generation) +
    "</strong><p>" +
    h(note) +
    "</p>" +
    '<button class="flat mini" id="verifyNow">지금 상태 확인</button></div>'
  );
}
export function difference(before, after) {
  const keys = [
    ["image", "이미지"],
    ["replicas", "복제본"],
    ["port", "포트"],
    ["profile", "자원"],
  ];
  const display = (spec, k) =>
    spec ? h(k === "profile" ? sizes[spec[k]] : spec[k]) : "—";
  return (
    '<div class="diff"><b>항목</b><b>이전</b><b>변경 후</b>' +
    keys
      .map(
        ([k, label]) =>
          "<small>" +
          label +
          "</small><span>" +
          display(before, k) +
          '</span><span class="' +
          (before?.[k] !== after?.[k] ? "changed" : "") +
          '">' +
          display(after, k) +
          "</span>",
      )
      .join("") +
    "</div>"
  );
}

export function csvText(values) {
  const csv = (row) =>
    row
      .map((x) => {
        let s = String(x ?? "");
        if (!Number.isFinite(x) && /^\s*[+@=-]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"', '""') + '"';
      })
      .join(",");
  return "\ufeff" + values.map(csv).join("\r\n") + "\r\n";
}
