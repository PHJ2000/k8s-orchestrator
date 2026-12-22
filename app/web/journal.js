import {
  h,
  icon,
  kinds,
  outcomes,
  dateTime,
  chip,
  difference,
} from "./display.js";

export function eventList(events, open) {
  return (
    events
      .map(
        (row) =>
          '<details id="log-' +
          h(row.id) +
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
      "<b>요청한 변경이 없습니다.</b></div>"
  );
}

export function eventCsv(events) {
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
  return "\ufeff" + values.map(csv).join("\r\n") + "\r\n";
}
