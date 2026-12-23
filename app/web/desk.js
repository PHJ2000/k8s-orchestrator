import { h, icon, kinds, dateTime, difference } from "./display.js";
import {
  metricsHtml, deploymentPage, rowsHtml, detailHtml,
} from "./deployments.js";
import { allocation, profileOptions, resourceTable, showForecast } from "./resources.js";
import { eventList, eventCsv } from "./journal.js";

const $ = (id) => document.getElementById(id);
document
  .querySelectorAll("[data-i]")
  .forEach((n) => (n.outerHTML = icon(n.dataset.i)));
const modes = { demo: "연습 공간", read: "조회 전용", apply: "실제 적용" };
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
  $("plan").hidden = tab !== "board";
  $("create").hidden = data.mode === "read" || tab !== "board";
}
function metrics() {
  const focus = document.activeElement?.dataset?.scope;
  $("metrics").innerHTML = metricsHtml(data.items, scope);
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
  const { rows, start, total, max, page, selection } = deploymentPage(
    data.items, scope, $("query").value, pageNo, selected, prefer,
  );
  const focus = document.activeElement?.dataset?.row;
  pageNo = page;
  selected = selection;
  $("count").textContent = total;
  $("pages").textContent =
    (rows.length ? start + 1 + "–" + (start + rows.length) : "0") +
    " / " +
    total +
    "개";
  $("prev").disabled = pageNo <= 0;
  $("next").disabled = pageNo >= max - 1;
  $("rows").innerHTML = rowsHtml(rows, selected);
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
function renderDetail() {
  const it = detail.item;
  const cur = it.current;
  $("detail").innerHTML = detailHtml(data, detail);
  $("back").onclick = () => {
    const row = $("rows").querySelector("[aria-pressed=true]");
    row?.focus();
    row?.scrollIntoView({ block: "center" });
  };
  if ($("verifyNow")) $("verifyNow").onclick = () => refresh(true, it.name);
  if (cur) $("yaml").onclick = () => yamlDialog(it.name, detail.yaml);
  if (cur && data.mode !== "read") {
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
  $("plan").hidden = value !== "board" || !data;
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
    $("events").innerHTML = eventList(events, open);
    $("older").hidden = !next;
    $("export").disabled = !events.length;
    $("sync").textContent = events.length + "건 조회";
  } catch (err) {
    if (req === logRequest && session) fault(err.message);
  }
}
function exportEvents() {
  download(
    "naru-" + (data?.namespace || "log") + ".csv",
    eventCsv(events),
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
      profileOptions(data.profiles, spec.profile) +
      '</select><span class="minor muted" id="limits"></span></label>' +
      buttons("변경 검토") +
      "</form>",
  );
  const limits = () => {
    const profile = $("profile").value, replicas = $("replicas").valueAsNumber;
    const [, ,cpuMax, memMax] = data.profiles[profile];
    let label = `개당 한도 ${cpuMax}m / ${memMax} MiB`;
    if (Number.isInteger(replicas) && replicas >= 0 && replicas <= data.maxReplicas) {
      const [cpu, mem] = allocation(data.profiles, { profile, replicas });
      label += replicas ? ` · 전체 요청 ${cpu}m / ${mem} MiB` : " · 0개로 설정하면 중지됩니다.";
    }
    $("limits").textContent = label;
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
      resourceTable("이 배포의 목표 자원", allocation(data.profiles, plan.before),
        allocation(data.profiles, plan.after)) +
      '<p class="hint muted minor">교체 중 추가 사용량은 제외한 목표 복제본 기준입니다.</p>' +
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
$("plan").onclick = () => showForecast(data, selected, { modal, download });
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
