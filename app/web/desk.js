"use strict";
const $ = (id) => document.getElementById(id);
const h = (value) =>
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
const icon = (name) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  shapes[name] +
  '"/></svg>';
document
  .querySelectorAll("[data-i]")
  .forEach((n) => (n.outerHTML = icon(n.dataset.i)));
const states = {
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
const kinds = {
  create: "생성",
  update: "수정",
  delete: "삭제",
  rollback: "이전 설정 복원",
  reset: "연습 초기화",
};
const outcomes = {
  accepted: "요청 수락",
  rejected: "거절",
  unknown: "결과 미확인",
  sent: "요청 기록",
};
const sizes = { small: "작게", medium: "보통", large: "크게" };
const modes = { demo: "연습 공간", read: "조회 전용", apply: "실제 적용" };
const views = [
  ["all", "전체 배포", "layers"],
  ["ready", "정상", "check"],
  ["rolling", "배포 중", "cycle"],
  ["blocked", "확인 필요", "warn"],
  ["other", "중지·기타", "stop"],
];
const $dialog = $("modal");
let session = "",
  data = null,
  selected = "",
  tab = "board",
  scope = "all",
  pageNo = 0,
  detail = null,
  events = [],
  next = null,
  byName = "",
  pending = false,
  reviewTicket = "",
  timer = 0,
  toastTimeout = 0,
  currentLoad = 0,
  selectedLoad = 0,
  logRequest = 0;
const countSize = 10;
const dateTime = (when, day = true) =>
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
function toast(text) {
  $("message").textContent = text;
  $("message").hidden = !text;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => ($("message").hidden = true), 4400);
}
function fault(message = "") {
  $("fault").textContent = message;
  $("fault").hidden = !message;
}
function download(name, text, mime) {
  const src = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = src;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(src), 5000);
}
function resetTab() {
  currentLoad++;
  selectedLoad++;
  logRequest++;
  data = null;
  selected = "";
  detail = null;
  scope = "all";
  pageNo = 0;
  events = [];
  byName = "";
  for (const n of [
    "events",
    "metrics",
    "rows",
    "detail",
    "notice",
    "place",
    "pages",
    "env",
    "sync",
    "count",
  ])
    $(n).replaceChildren();
  for (const n of ["query", "eventName", "key"]) $(n).value = "";
  closeModal();
  fault();
  toast("");
  setView("board");
}
function locked(message = "") {
  session = "";
  try {
    sessionStorage.removeItem("naru.session");
  } catch {}
  resetTab();
  $("gate").hidden = false;
  $("desk").hidden = true;
  $("gateError").textContent = message;
  $("key").focus();
}
async function api(path, method = "GET", body = null, access = session) {
  const headers = { Authorization: "Bearer " + access };
  if (body !== null) headers["Content-Type"] = "application/json";
  const abort = new AbortController();
  const handle = setTimeout(() => abort.abort(), 20000);
  try {
    const response = await fetch("/api/" + path, {
      method,
      headers,
      signal: abort.signal,
      body: body === null ? null : JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    const item = await response.json();
    if (!response.ok) {
      if (response.status === 401 && session === access)
        locked("접속 시간이 끝났습니다. 키를 다시 입력하세요.");
      const err = Error(item.message || "요청을 처리하지 못했습니다.");
      err.code = item.code || "server";
      throw err;
    }
    return item;
  } catch (err) {
    if (err.code && typeof err.code === "string") throw err;
    throw Error(
      "응답을 확인하지 못했습니다. 다시 시도하기 전에 상태와 기록을 확인하세요.",
    );
  } finally {
    clearTimeout(handle);
  }
}
async function openDesk(key) {
  $("gateError").textContent = "";
  try {
    if (key) {
      const res = await api("session", "POST", null, key);
      session = res.session;
      try {
        sessionStorage.setItem("naru.session", session);
      } catch {}
    }
    $("key").value = "";
    $("gate").hidden = true;
    $("desk").hidden = false;
    $("create").hidden = true;
    await refresh(true);
  } catch (err) {
    locked(err.message);
  }
}
$("access").onsubmit = async (e) => {
  e.preventDefault();
  const key = $("key").value.trim();
  $("key").value = "";
  if (!/^[A-Za-z0-9_~.-]{32,160}$/.test(key))
    return locked("접속 키의 길이와 문자를 확인하세요.");
  await openDesk(key);
};
$("lock").onclick = async () => {
  const previous = session;
  locked();
  try {
    await api("session", "DELETE", null, previous);
  } catch {
    $("gateError").textContent =
      "탭에서 접속 정보를 지웠습니다. 서버 연결도 종료하려면 실행 중인 프로그램을 닫으세요.";
  }
};
const inScope = (group, phase) =>
  group === "all" ||
  group === phase ||
  (group === "rolling" && phase === "pending") ||
  (group === "other" && ["paused", "stopped", "deleting"].includes(phase));
const filtered = () => {
  const q = $("query").value.toLowerCase().trim();
  return data.items.filter(
    (it) =>
      inScope(scope, it.phase) &&
      (it.name + " " + it.image).toLowerCase().includes(q),
  );
};
const badge = (it) =>
  '<span class="pill ' + it.phase + '">' + states[it.phase][0] + "</span>";
const chip = (it) =>
  '<span class="pill ' +
  (it.result === "accepted" ? "ready" : it.result) +
  '">' +
  outcomes[it.result] +
  "</span>";
const shortImage = (img) =>
  img.includes("@sha256:")
    ? "sha256:" + img.split("@sha256:").at(-1).slice(0, 12)
    : img.split("/").at(-1).split(":").at(-1);
function notice() {
  $("place").innerHTML =
    icon("grid") + "<span>" + h(data.namespace) + "</span>";
  $("env").className = "mode " + data.mode;
  $("env").textContent = modes[data.mode];
  $("notice").className = "notice " + (data.mode === "apply" ? "apply" : "");
  const msg =
    data.mode === "demo"
      ? "이 PC에만 저장되는 연습 공간입니다. 실제 클러스터에는 연결하지 않습니다."
      : (data.mode === "read"
          ? "조회만 가능합니다. "
          : "확인한 변경은 이 클러스터에 적용됩니다. ") +
        data.server +
        " / " +
        data.namespace;
  $("notice").innerHTML =
    '<div class="text">' +
    icon("info") +
    "<span>" +
    h(msg) +
    "</span></div>" +
    (data.mode === "demo"
      ? '<button class="flat mini" id="reset">연습 초기화</button>'
      : "");
  if ($("reset")) $("reset").onclick = resetDialog;
  $("create").hidden = data.mode === "read" || tab !== "board";
}
function metrics() {
  const focus = document.activeElement?.dataset?.scope;
  $("metrics").innerHTML = views
    .map(([id, label, ic]) => {
      const count = data.items.filter((x) => inScope(id, x.phase)).length;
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
  $("metrics")
    .querySelectorAll("button")
    .forEach((el) => {
      el.onclick = () => {
        scope = el.dataset.scope === scope ? "all" : el.dataset.scope;
        pageNo = 0;
        metrics();
        renderRows();
      };
      if (el.dataset.scope === focus) el.focus({ preventScroll: true });
    });
}
function renderRows(refreshDetail = false, prefer = "") {
  if (!data) return;
  const items = filtered();
  const idx = items.findIndex((it) => it.name === prefer);
  if (idx >= 0) pageNo = Math.floor(idx / countSize);
  const max = Math.max(1, Math.ceil(items.length / countSize));
  pageNo = Math.min(Math.max(0, pageNo), max - 1);
  const start = countSize * pageNo;
  const rows = items.slice(start, start + countSize);
  const focus = document.activeElement?.dataset?.row;
  if (idx >= 0) selected = prefer;
  else if (!rows.some((it) => it.name === selected))
    selected = rows[0]?.name || "";
  $("count").textContent = items.length;
  $("pages").textContent =
    (rows.length ? start + 1 + "–" + (start + rows.length) : "0") +
    " / " +
    items.length +
    "개";
  $("prev").disabled = pageNo <= 0;
  $("next").disabled = pageNo >= max - 1;
  $("rows").innerHTML = rows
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
  if (!rows.length) {
    $("rows").innerHTML =
      '<div class="empty">' +
      icon("layers") +
      "<b>" +
      (data.items.length
        ? "조건에 맞는 배포가 없습니다"
        : "아직 배포가 없습니다") +
      "</b>" +
      (data.items.length
        ? '<button id="clearSearch">조건 지우기</button>'
        : "<span>현재 네임스페이스를 확인하세요.</span>") +
      "</div>";
    if ($("clearSearch"))
      $("clearSearch").onclick = () => {
        scope = "all";
        $("query").value = "";
        metrics();
        renderRows();
        $("query").focus();
      };
  }
  $("rows")
    .querySelectorAll("button.row")
    .forEach((el) => {
      if (el.dataset.row === focus) el.focus({ preventScroll: true });
      el.onclick = async () => {
        const target = el.dataset.row;
        selected = target;
        await renderRows(true);
        if (target !== selected || tab !== "board") return;
        if (matchMedia("(max-width:940px)").matches) {
          $("detail").focus({ preventScroll: true });
          $("detail").scrollIntoView({ block: "start" });
        }
      };
    });
  if (!selected) {
    selectedLoad++;
    detail = null;
    $("detail").innerHTML =
      '<div class="empty">' +
      icon("box") +
      "<b>배포를 선택하세요.</b><span>설정과 준비 상태를 여기에서 확인합니다.</span></div>";
  } else if (refreshDetail || detail?.item?.name !== selected) {
    return loadDetail(selected);
  }
}
async function loadDetail(name) {
  const req = ++selectedLoad;
  if (detail?.item?.name !== name) {
    detail = null;
    $("detail").innerHTML = '<p class="minor muted">설정 확인 중…</p>';
  }
  try {
    const result = await api("deployments/" + encodeURIComponent(name));
    if (req !== selectedLoad || name !== selected) return;
    const same = detail && JSON.stringify(result) === JSON.stringify(detail);
    detail = result;
    if (!same) renderDetail();
  } catch (err) {
    if (req !== selectedLoad || name !== selected) return;
    detail = null;
    $("detail").innerHTML =
      '<p class="error" role="alert">' + h(err.message) + "</p>";
  }
}
function profileText(size) {
  const [cpu, mem] = data.profiles[size];
  return sizes[size] + " · " + cpu + "m / " + mem + " MiB";
}
function verificationPanel(record) {
  if (!record) return "";
  const note = {
    ready: "검토한 설정과 일치하며 모든 복제본을 사용할 수 있습니다.",
    stopped: "검토한 설정과 일치하며 복제본이 0개입니다.",
    replaced: "같은 이름으로 다른 배포가 만들어졌습니다. 이전 기록과 구분하세요.",
    changed: "세대 또는 실행 설정이 달라졌습니다. 현재 명세를 확인하세요.",
    legacy: "이전 기록에 적용 세대 정보가 없어 완료 여부를 대조할 수 없습니다.",
    unknown: "요청 결과가 불분명합니다. 다시 적용하기 전에 클러스터와 대조하세요.",
    blocked: "배포가 중단되었습니다. 이전 설정 복원 가능 여부를 확인하세요.",
    pending: "요청이 수락되었습니다. 컨트롤러가 새 세대를 확인하기 전입니다.",
    rolling: "설정이 일치합니다. 새 복제본이 준비되는 중입니다.",
    deleting: "삭제 진행 중입니다. 목록에서 사라지는지 확인하세요.",
    paused: "현재 배포가 일시 정지되었습니다.",
  }[record.result];
  const generation = record.generation == null ? "" : " · 요청 세대 " + record.generation;
  const ok = ["ready", "stopped"].includes(record.result);
  return (
    '<div id="verification" role="status" class="verification' + (ok ? " complete" : "") + '">' +
    "<strong>최근 요청 대조 · " + h(kinds[record.action]) + " #" + h(record.id) +
    h(generation) + "</strong><p>" + h(note) + "</p>" +
    '<button class="flat mini" id="verifyNow">지금 상태 확인</button></div>'
  );
}
function renderDetail() {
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
      ["자원 요청", profileText(cur.profile)],
    );
  else info.unshift(["컨테이너", it.count + "개"]);
  const hint =
    it.phase === "blocked" && data.mode === "demo"
      ? "연습용 지연 사례입니다. 버전이나 크기를 바꿔 다시 진행해 보세요."
      : states[it.phase][1];
  const actions = mutable
    ? '<button class="primary" id="edit">' + icon("edit") + "설정 변경</button>"
    : "";
  $("detail").innerHTML =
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
    "</div>";
  $("back").onclick = () => {
    const row = $("rows").querySelector("[aria-pressed=true]");
    row?.focus();
    row?.scrollIntoView({ block: "center" });
  };
  if ($("verifyNow")) $("verifyNow").onclick = () => refresh(true, it.name);
  if (cur) $("yaml").onclick = () => yamlDialog(it.name, detail.yaml);
  if (mutable) {
    $("edit").onclick = () => editDialog(cur, it.version);
    $("remove").onclick = () => previewTarget("delete", it);
    if (detail.previous)
      $("undo").onclick = () => previewTarget("rollback", it);
  }
  if ($("logLink"))
    $("logLink").onclick = () => {
      setView("log");
      $("eventName").value = it.name;
      loadEvents(it.name);
      $("main").focus();
    };
}
async function refresh(hard = false, prefer = "") {
  const req = ++currentLoad;
  if (!session || pending || $dialog.open) return;
  if (tab === "log") return loadEvents($("eventName").value.trim());
  if (hard) $("sync").textContent = "확인 중…";
  try {
    const result = await api("desk");
    if (
      req !== currentLoad ||
      !session ||
      pending ||
      $dialog.open ||
      tab !== "board"
    )
      return;
    const changed =
      !data || JSON.stringify(result.items) !== JSON.stringify(data.items);
    const initial = !data;
    data = result;
    $("sync").textContent = dateTime(data.at, false) + " 확인";
    fault();
    if (initial || hard) notice();
    if (changed || hard) {
      metrics();
      renderRows(true, prefer);
    }
  } catch (err) {
    if (req === currentLoad && session) {
      fault(err.message + " 이전에 불러온 결과일 수 있습니다.");
      $("sync").textContent = "갱신 실패";
    }
  }
}
function setView(value) {
  tab = value;
  currentLoad++;
  logRequest++;
  $("board").hidden = value !== "board";
  $("logbook").hidden = value === "board";
  $("viewTitle").textContent = value === "board" ? "배포 현황" : "변경 기록";
  $("create").hidden = value !== "board" || !data || data.mode === "read";
  $("export").hidden = value === "board";
  $("export").disabled = true;
  $("auto").parentElement.hidden = value !== "board";
  $("sync").textContent = "";
  const board = value === "board";
  $(board ? "history" : "deployments").removeAttribute("aria-current");
  $(board ? "deployments" : "history").setAttribute("aria-current", "page");
  fault();
}
function difference(before, after) {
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
async function loadEvents(name = "", before = null) {
  const req = ++logRequest;
  if (before === null) {
    events = [];
    next = null;
    $("events").replaceChildren();
    $("older").hidden = true;
    $("export").disabled = true;
  }
  if (name && !/^[a-z][a-z0-9-]{0,49}$/.test(name)) {
    fault("정확한 배포 이름을 입력하거나 지우고 전체를 확인하세요.");
    return;
  }
  const params = new URLSearchParams();
  if (name) params.set("name", name);
  if (before) params.set("before", String(before));
  const open = new Set(
    [...$("events").querySelectorAll("details[open]")].map((el) => el.id),
  );
  try {
    const result = await api("journal?" + params);
    if (req !== logRequest || tab !== "log" || !session) return;
    fault();
    byName = name;
    next = result.next;
    events.push(...result.events);
    $("events").innerHTML =
      events
        .map(
          (row) =>
            '<details id="log-' +
            row.id +
            '" ' +
            (open.has("log-" + row.id) ? "open" : "") +
            '><summary class="event"><time class="minor muted" datetime="' +
            h(row.created) +
            '">' +
            dateTime(row.created) +
            "</time><b>" +
            h(row.name) +
            '</b><span class="action">' +
            kinds[row.action] +
            "</span>" +
            chip(row) +
            icon("next") +
            "</summary>" +
            (row.before || row.after
              ? difference(row.before, row.after)
              : "<p>연습 배포를 처음 상태로 되돌렸습니다.</p>") +
            '<p class="minor muted">기록 번호 ' +
            h(row.entry) +
            (row.code ? " · " + h(row.code) : "") +
            "</p></details>",
        )
        .join("") ||
      '<div class="empty">' +
        icon("layers") +
        "<b>요청한 변경이 없습니다.</b></div>";
    $("older").hidden = !next;
    $("export").disabled = !events.length;
    $("sync").textContent = events.length + "건 조회";
  } catch (err) {
    if (req === logRequest && session) fault(err.message);
  }
}
function exportEvents() {
  const csv = (row) =>
    row
      .map((x) => {
        let s = String(x ?? "");
        if (/^\s*[+@=-]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"', '""') + '"';
      })
      .join(",");
  const fields = ["image", "replicas", "port", "profile"];
  const values = [
    [
      "시각 UTC",
      "대상",
      "종류",
      "결과",
      "이전 이미지",
      "이전 수",
      "이전 포트",
      "이전 자원",
      "새 이미지",
      "새 수",
      "새 포트",
      "새 자원",
      "기록 번호",
    ],
    ...events.map((row) => [
      row.created,
      row.name,
      kinds[row.action],
      outcomes[row.result],
      ...fields.map((k) => row.before?.[k]),
      ...fields.map((k) => row.after?.[k]),
      row.entry,
    ]),
  ];
  download(
    "naru-" + (data?.namespace || "log") + ".csv",
    "\ufeff" + values.map(csv).join("\r\n") + "\r\n",
    "text/csv;charset=utf-8",
  );
}
function busy(value) {
  pending = value;
  if ($dialog.open)
    $dialog.querySelectorAll("button").forEach((el) => (el.disabled = value));
}
async function leaveReview(back) {
  if (pending) return;
  if (!reviewTicket) return closeModal();
  const ticket = reviewTicket;
  busy(true);
  try {
    const reply = await api("plans/" + ticket, "DELETE");
    if (reply.result !== "cancelled")
      throw Error("검토 취소 응답을 확인하세요.");
    if (reviewTicket !== ticket) return;
    closeModal();
    if (back) back();
    else toast("검토를 취소했습니다. 이 검토로는 적용할 수 없습니다.");
  } catch (err) {
    if (!session || reviewTicket !== ticket) return;
    // A lost response or an already consumed ticket is not proof of cancellation.
    clearInterval(timer);
    alertDialog(err);
    $("apply").disabled = true;
    $("remaining").textContent =
      "취소를 확인하지 못했습니다. 적용 여부는 배포 상태와 변경 기록에서 확인하세요.";
    if ($("return")) $("return").disabled = true;
    if (err.code === "expired") {
      reviewTicket = "";
      $("cancel").textContent = "닫기";
    } else {
      $("cancel").textContent = "취소 재시도";
      if (!$("dismissOnly")) {
        const dismiss = document.createElement("button");
        dismiss.id = "dismissOnly";
        dismiss.type = "button";
        dismiss.textContent = "창만 닫기";
        dismiss.onclick = closeModal;
        $("cancel").before(dismiss);
      }
    }
  }
}
function closeModal() {
  reviewTicket = "";
  clearInterval(timer);
  pending = false;
  if ($dialog.open) $dialog.close();
  $("dialogError").textContent = "";
  $("content").replaceChildren();
  $("close").disabled = false;
}
function modal(title, body) {
  clearInterval(timer);
  $("dialogTitle").textContent = title;
  $("content").innerHTML = body;
  $("dialogError").textContent = "";
  busy(false);
  if (!$dialog.open) $dialog.showModal();
  $dialog.scrollTop = 0;
  if ($("cancel")) $("cancel").onclick = closeModal;
}
function alertDialog(err) {
  if (!$dialog.open || !session) return;
  busy(false);
  $("dialogError").textContent = err.message;
  $("dialogError").focus();
  if (
    ["changed", "expired", "unconfirmed", "unexpected", "storage"].includes(
      err.code,
    ) ||
    !err.code
  ) {
    if ($("apply")) $("apply").disabled = true;
  }
}
const buttons = (text, kind = "primary", id = "submit") =>
  '<div class="dialog-end"><button class="flat" type="button" id="cancel">취소</button><button type="submit" id="' +
  id +
  '" class="' +
  kind +
  '">' +
  text +
  "</button></div>";
function yamlDialog(name, yaml) {
  modal(
    "배포 명세",
    '<p class="muted hint">나루의 실행 설정을 담은 명세입니다. 서버 상태와 추가 메타데이터는 포함하지 않습니다.</p><pre tabindex="0">' +
      h(yaml) +
      '</pre><div class="dialog-end"><button type="button" id="cancel">닫기</button><button class="primary" id="save">' +
      icon("download") +
      "YAML 저장</button></div>",
  );
  $("save").onclick = () => download(name + ".yaml", yaml, "application/yaml");
}
function editDialog(existing = null, version = "", draft = null) {
  const editing = Boolean(existing);
  const spec = draft ||
    existing || {
      name: "",
      replicas: Math.min(2, data.maxReplicas),
      image: "",
      port: 8080,
      profile: "small",
    };
  const example =
    data.images[0] + "catalog" + (data.digest ? "@sha256:…" : ":2.1.0");
  modal(
    editing ? "설정 변경" : "새 배포",
    '<p class="notice ' +
      data.mode +
      '">' +
      modes[data.mode] +
      " · " +
      h(data.namespace) +
      "<br>비루트 사용자와 읽기 전용 파일 시스템을 지원하고 TCP 포트를 여는 이미지를 사용하세요.</p>" +
      '<form id="settings"><label>배포 이름<input type="text" id="name" value="' +
      h(spec.name) +
      '" required maxlength="50" pattern="[a-z][a-z0-9]*(?:\x2d[a-z0-9]+)*" placeholder="catalog-api" title="영문 소문자로 시작하고 숫자와 붙임표만 허용합니다." spellcheck="false" ' +
      (editing ? "readonly" : "") +
      "></label>" +
      '<label>컨테이너 이미지<input id="image" required type="text" maxlength="330" value="' +
      h(spec.image) +
      '" placeholder="' +
      h(example) +
      '" spellcheck="false"><span class="muted minor">허용 경로 <code>' +
      h(data.images.join(" · ")) +
      "</code><br>" +
      (data.digest
        ? "@sha256: 뒤에 64자리 다이제스트를 입력하세요."
        : "버전 태그 또는 다이제스트가 필요합니다. latest는 사용할 수 없습니다.") +
      "</span></label>" +
      '<div class="pair"><label>복제본 수<input required id="replicas" type="number" min="0" max="' +
      data.maxReplicas +
      '" value="' +
      spec.replicas +
      '"></label>' +
      '<label>TCP 포트<input required id="port" type="number" min="1024" max="65535" value="' +
      spec.port +
      '"></label></div>' +
      '<label>복제본당 자원 요청<select id="profile">' +
      Object.keys(sizes)
        .map(
          (key) =>
            '<option value="' +
            key +
            '" ' +
            (spec.profile === key ? "selected" : "") +
            ">" +
            profileText(key) +
            "</option>",
        )
        .join("") +
      '</select><span class="minor muted" id="limits"></span></label>' +
      buttons("변경 검토") +
      "</form>",
  );
  const limits = () => {
    const nums = data.profiles[$("profile").value];
    const n = $("replicas").valueAsNumber;
    $("limits").textContent =
      "한도 " +
      nums[2] +
      "m / " +
      nums[3] +
      " MiB" +
      (Number.isInteger(n) && n >= 0 && n <= data.maxReplicas
        ? n
          ? " · 전체 요청 " + nums[0] * n + "m / " + nums[1] * n + " MiB"
          : " · 0개로 설정하면 중지됩니다."
        : "");
  };
  $("replicas").oninput = limits;
  $("profile").onchange = limits;
  limits();
  $("settings").onsubmit = async (e) => {
    e.preventDefault();
    if (pending) return;
    const values = {
      name: $("name").value.trim(),
      image: $("image").value.trim(),
      replicas: $("replicas").valueAsNumber,
      port: $("port").valueAsNumber,
      profile: $("profile").value,
    };
    busy(true);
    try {
      const plan = await api(
        "plans/" + (editing ? "update" : "create"),
        "POST",
        editing ? { ...values, version } : values,
      );
      approveDialog(plan, () => editDialog(existing, version, values));
    } catch (err) {
      alertDialog(err);
    }
  };
  $(editing ? "image" : "name").focus();
}
async function previewTarget(action, item) {
  if (pending) return;
  modal(
    kinds[action] + " 검토",
    '<p class="muted">대상과 설정을 확인하고 있습니다.</p>',
  );
  busy(true);
  try {
    const plan = await api("plans/" + action, "POST", {
      name: item.name,
      version: item.version,
    });
    approveDialog(plan);
  } catch (err) {
    alertDialog(err);
  }
}
function approveDialog(plan, back) {
  const deleting = plan.action === "delete";
  const danger = deleting || plan.after?.replicas === 0;
  const confirm = deleting || plan.mode === "apply" || danger;
  const where = plan.server
    ? h(plan.server) + " / " + h(plan.namespace)
    : "연습 공간 · " + h(plan.namespace);
  const explain = deleting
    ? "현재 대상만 조회했습니다. 삭제하면 이 화면에서 복원할 수 없습니다."
    : plan.mode === "apply"
      ? "서버의 사전 검증을 통과했습니다. 아직 적용되지 않았습니다."
      : "연습용 설정입니다. 이 PC에만 반영됩니다.";
  modal(
    kinds[plan.action] + " 검토",
    '<div class="notice ' +
      (plan.mode === "apply" || danger ? "apply" : "") +
      '"><strong>' +
      where +
      "</strong><br>" +
      explain +
      (plan.after?.replicas === 0
        ? "<br>복제본이 0개가 되면 실행이 중지됩니다."
        : "") +
      "</div>" +
      "<h3>" +
      h(plan.name) +
      "</h3>" +
      difference(plan.before, plan.after) +
      (plan.yaml
        ? '<details><summary>적용할 YAML 보기</summary><pre tabindex="0">' +
          h(plan.yaml) +
          '</pre><button id="save" class="mini" type="button">' +
          icon("download") +
          "명세 저장</button></details>"
        : "") +
      '<form id="approval">' +
      (confirm
        ? '<label>확인하려면 아래 대상을 그대로 입력하세요.<span class="target">' +
          h(plan.phrase) +
          '</span><input id="phrase" required autocomplete="off" spellcheck="false" maxlength="130" aria-label="대상 확인"></label>'
        : "") +
      '<p id="remaining" class="minor muted"></p>' +
      '<div class="dialog-end">' +
      (back
        ? '<button id="return" class="flat" type="button">다시 편집</button>'
        : "") +
      buttons(
        deleting
          ? "삭제 확정"
          : plan.mode === "demo"
            ? "연습 공간에 적용"
            : "실제 적용",
        danger ? "danger" : "primary",
        "apply",
      ) +
      "</div></form>",
  );
  reviewTicket = plan.ticket;
  $("cancel").onclick = () => leaveReview();
  if (back) $("return").onclick = () => leaveReview(back);
  if ($("save"))
    $("save").onclick = () =>
      download(plan.name + ".yaml", plan.yaml, "application/yaml");
  const end = performance.now() + 1000 * plan.expiresIn;
  const remaining = () => {
    const sec = Math.max(0, Math.ceil((end - performance.now()) / 1000));
    $("remaining").textContent = sec
      ? "검토 유효 시간 " +
        Math.floor(sec / 60) +
        "분 " +
        String(sec % 60).padStart(2, "0") +
        "초"
      : "검토가 만료되었습니다. 다시 검토하세요.";
    if (!sec) {
      $("apply").disabled = true;
      clearInterval(timer);
    }
  };
  remaining();
  timer = setInterval(remaining, 1000);
  $("approval").onsubmit = async (e) => {
    e.preventDefault();
    if (pending || $("apply").disabled || reviewTicket !== plan.ticket) return;
    const phrase = confirm ? $("phrase").value : plan.phrase;
    if (phrase !== plan.phrase) {
      $("dialogError").textContent = "대상 이름을 그대로 입력하세요.";
      $("phrase").focus();
      return;
    }
    busy(true);
    try {
      await api("plans/" + plan.ticket + "/apply", "POST", { phrase });
      if (reviewTicket !== plan.ticket) return;
      closeModal();
      scope = "all";
      $("query").value = "";
      toast(plan.name + " · " + kinds[plan.action] + " 요청이 수락되었습니다.");
      await refresh(true, deleting ? "" : plan.name);
    } catch (err) {
      if (reviewTicket !== plan.ticket) return;
      alertDialog(err);
      if (err.code !== "phrase") {
        clearInterval(timer);
        $("apply").disabled = true;
        if ($("return")) $("return").disabled = true;
        $("remaining").textContent =
          "상태와 변경 기록을 확인한 뒤 새 검토를 시작하세요.";
        if (!err.code || err.code === "server") {
          // Transport failure: the plan might still be unused. A cancellation
          // can revoke that ticket but can never undo an accepted deployment.
          $("cancel").textContent = "미사용 검토 취소";
        } else {
          $("cancel").textContent = "닫기";
          reviewTicket = "";
        }
      }
    }
  };
  if (confirm) $("phrase").focus();
  else $("cancel").focus();
}
function resetDialog() {
  modal(
    "연습 공간 초기화",
    '<form id="resetForm"><p>저장된 연습 배포를 지우고 처음의 다섯 사례를 다시 만듭니다. 이 작업은 되돌릴 수 없습니다. 변경 기록은 보존합니다.</p><label>확인하려면 sandbox를 입력하세요.<input id="resetPhrase" required pattern="sandbox" autocomplete="off"></label>' +
      buttons("초기화 확정", "danger") +
      "</form>",
  );
  $("resetForm").onsubmit = async (e) => {
    e.preventDefault();
    if (pending) return;
    busy(true);
    try {
      await api("demo/reset", "POST", { phrase: $("resetPhrase").value });
      closeModal();
      scope = "all";
      $("query").value = "";
      pageNo = 0;
      selected = "";
      toast("연습 배포를 초기화했습니다.");
      await refresh(true);
    } catch (err) {
      alertDialog(err);
    }
  };
}
$("prev").onclick = () => {
  pageNo--;
  renderRows();
};
$("next").onclick = () => {
  pageNo++;
  renderRows();
};
$("query").oninput = () => {
  pageNo = 0;
  renderRows();
};
$("deployments").onclick = () => {
  setView("board");
  refresh(true);
};
$("history").onclick = () => {
  setView("log");
  $("eventName").value = "";
  loadEvents();
};
$("refresh").onclick = () => refresh(true);
$("create").onclick = () => editDialog();
$("export").onclick = exportEvents;
$("filterEvents").onsubmit = (e) => {
  e.preventDefault();
  loadEvents($("eventName").value.trim());
};
$("older").onclick = () => loadEvents(byName, next);
$("close").onclick = () => leaveReview();
$dialog.addEventListener("cancel", (e) => {
  e.preventDefault();
  if (!pending) void leaveReview();
});
// pagehide is best effort. Server expiry and session invalidation are authoritative.
window.addEventListener("pagehide", () => {
  if (!session || !reviewTicket || pending) return;
  void fetch("/api/plans/" + reviewTicket, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + session },
    credentials: "omit",
    redirect: "error",
    keepalive: true,
  }).catch(() => {});
  closeModal();
});
setInterval(() => {
  if (
    !document.hidden &&
    session &&
    tab === "board" &&
    $("auto").checked &&
    !$dialog.open &&
    data
  )
    refresh();
}, 15000);
async function init() {
  const once = new URLSearchParams(location.hash.slice(1)).get("open");
  if (location.hash) history.replaceState({}, "", location.pathname);
  try {
    session = sessionStorage.getItem("naru.session") || "";
  } catch {}
  if (once && /^[A-Za-z0-9_-]{43}$/.test(once)) await openDesk(once);
  else if (session) await openDesk();
  else locked();
}
init();
