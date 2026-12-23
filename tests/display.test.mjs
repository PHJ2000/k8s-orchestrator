import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterItems,
  shortImage,
  verificationPanel,
  difference,
} from "../app/web/display.js";
import { eventList, eventCsv } from "../app/web/journal.js";

test("배포 상태 그룹과 이름·이미지 검색을 함께 적용한다", () => {
  const items = [
    "pending",
    "rolling",
    "blocked",
    "paused",
    "stopped",
    "deleting",
    "ready",
  ].map((phase, id) => ({
    phase,
    name: "test-" + id,
    image: "sample:v" + id,
  }));
  assert.deepEqual(filterItems(items, "rolling", " TESt "), items.slice(0, 2));
  assert.deepEqual(filterItems(items, "other", ""), items.slice(3, 6));
  assert.deepEqual(filterItems(items, "all", "v2"), [items[2]]);
  assert.equal(
    shortImage("demo/image@sha256:" + "a".repeat(64)),
    "sha256:aaaaaaaaaaaa",
  );
});

test("대기가 끝난 정상 배포와 의도한 중지만 요청 대조 완료로 표시한다", () => {
  for (const result of [
    "ready",
    "stopped",
    "unknown",
    "changed",
    "rolling",
    "legacy",
    "replaced",
    "pending",
  ]) {
    const html = verificationPanel({
      result,
      action: "create",
      id: 7,
      generation: 1,
    });
    assert.equal(
      html.includes("verification complete"),
      ["ready", "stopped"].includes(result),
    );
    assert.ok(html.includes("요청 세대 1"));
  }
  assert.equal(verificationPanel(null), "");
});

test("이전·이후 차이와 기록을 안전한 텍스트로 표시하고 펼친 항목을 유지한다", () => {
  const before = { image: "abc:v1", replicas: 0, port: 80, profile: "small" };
  const after = { ...before, image: "<바뀐 이름>" };
  const markup = difference(before, after);
  assert.equal(markup.match(/class="changed"/g)?.length, 1);
  assert.ok(markup.includes("&lt;바뀐 이름&gt;"));
  const html = eventList(
    [
      {
        id: 2,
        entry: "a&b",
        name: "<샘플>",
        action: "update",
        result: "accepted",
        before,
        after,
      },
    ],
    new Set(["log-2"]),
  );
  assert.ok(html.includes('id="log-2" open'));
  assert.ok(html.includes("&lt;샘플&gt;"));
  assert.ok(html.includes("a&amp;b"));
  assert.ok(!html.includes("<샘플>"));
});

test("기록 CSV는 내려받은 순서, BOM, 한글, 따옴표, 복제본 0개를 보존한다", () => {
  const csv = eventCsv([
    {
      created: "now",
      action: "update",
      name: '=x,"y"',
      result: "accepted",
      after: { replicas: 0 },
      entry: "01",
    },
  ]);
  assert.equal(csv[0], "\ufeff");
  assert.ok(csv.endsWith("\r\n"));
  assert.deepEqual(csv.split("\r\n").slice(1), [
    '"now","\'=x,""y""","수정","요청 수락","","","","","","0","","","01"',
    "",
  ]);
});

import { deploymentPage } from "../app/web/deployments.js";
test("선호 대상을 포함한 쪽을 선택하고 목록이 줄면 마지막 유효한 쪽으로 이동한다", () => {
  const items = Array.from({ length: 21 }, (_, i) => ({
    name: "demo-" + i,
    image: "test",
    phase: i % 2 ? "ready" : "pending",
  }));
  const last = deploymentPage(items, "all", "", 0, "demo-2", "demo-20");
  assert.deepEqual(last.rows, [items[20]]);
  assert.equal(last.page, 2);
  assert.equal(last.selection, "demo-20");
  const smaller = deploymentPage(items, "ready", "", last.page, last.selection);
  assert.equal(smaller.page, 0);
  assert.equal(smaller.selection, "demo-1");
  const empty = deploymentPage(items, "all", "unknown", 8, "demo-3");
  assert.deepEqual(empty, {
    page: 0,
    selection: "",
    rows: [],
    total: 0,
    max: 1,
    start: 0,
  });
});

import {
  allocation,
  forecast,
  forecastCsv,
  resourceTable,
  showForecast,
} from "../app/web/resources.js";

const sample = {
  at: "2026-12-12T00:00:00Z",
  namespace: "sandbox",
  profiles: { small: [100, 128, 300, 256], large: [500, 512, 1500, 1024] },
  maxReplicas: 4,
  items: [
    {
      name: "first",
      current: { replicas: 2, profile: "large", image: "secret:v1" },
    },
    { name: "second", current: { replicas: 0, profile: "small" } },
    { name: "unknown", current: null },
  ],
};

test("여러 배포를 합산하고 관리 밖 대상과 관측값은 제외한다", () => {
  const before = structuredClone(sample);
  const plan = forecast(
    sample,
    new Map([
      ["first", { replicas: 0, profile: "large" }],
      ["second", { replicas: 4, profile: "small" }],
      ["unknown", { replicas: 4, profile: "large" }],
    ]),
  );
  assert.equal(plan.excluded, 1);
  assert.deepEqual(plan.before, [1000, 1024, 3000, 2048]);
  assert.deepEqual(plan.after, [400, 512, 1200, 1024]);
  assert.deepEqual(plan.rows[0].to, allocation(sample.profiles, null));
  assert.deepEqual(sample, before);
  const csv = forecastCsv({ ...sample, namespace: "=x" }, plan);
  assert.ok(csv.includes('"\u0027=x","1"'));
  assert.ok(!csv.includes("secret") && !csv.includes("unknown"));
  assert.match(csv, /"합계","","","1000".+"400","512","1200","1024"\r\n$/);
});

test("입력 오류를 합계에 섞지 않고 증감 부호와 제목을 안전하게 표시한다", () => {
  for (const replicas of [1.5, NaN, -1, 5]) {
    assert.throws(
      () =>
        forecast(sample, new Map([["first", { replicas, profile: "small" }]])),
      RangeError,
    );
  }
  const html = resourceTable("<계획>", [0, 10, 1, 1], [12, 2, 1, 1]);
  assert.match(html, /&lt;계획&gt;/);
  assert.match(html, />\+12</);
  assert.match(html, />-8</);
});

test("조회 전용의 관리 밖 대상만 있으면 가짜 0 합계를 제시하지 않는다", () => {
  let view;
  showForecast(
    { ...sample, mode: "read", items: [sample.items.at(-1)] },
    "unknown",
    {
      modal: (_, body) => {
        view = body;
      },
    },
  );
  assert.match(view, /계산 제외 1개/);
  assert.doesNotMatch(view, /savePlan|<table/);
});

import {
  saveDraft,
  readDraft,
  compareBudget,
  fileLimit,
} from "../app/web/plan-file.js";

const desk = {
  ...sample,
  resourceBaseline: "a".repeat(64),
  server: "private-server",
  access: "private-key",
};
const edits = new Map([
  ["first", { replicas: 0, profile: "large", image: "not-in-file" }],
]);
const saved = saveDraft(desk, edits, [0, null]);

test("작업대나 접속 정보, 이미지 없이 복제본 0개와 예산을 이어서 비교한다", () => {
  for (const secret of [
    "secret",
    "not-in-file",
    "private-server",
    "private-key",
    "image",
    "access",
  ])
    assert.ok(!saved.includes(secret));
  const restored = readDraft(desk, saved);
  assert.deepEqual(restored.budgets, [0, null]);
  assert.deepEqual(
    [...restored.edits],
    [["first", { replicas: 0, profile: "large" }]],
  );
  const result = forecast(desk, restored.edits);
  assert.deepEqual(compareBudget(result, restored.budgets), [0, null]);
  assert.deepEqual(compareBudget(forecast(desk), [100, 1100]), [-900, 76]);
  assert.equal(
    forecastCsv(desk, result),
    forecastCsv(desk, result, [null, null]),
  );
  assert.match(forecastCsv(desk, forecast(desk), [100, 1100]), /"-900","76"/);
});

test("잘못된 형식, 기준 변경, 중복, 제외 대상, 초과 복제본과 잘못된 예산은 거부한다", () => {
  const doc = JSON.parse(saved);
  const edit = doc.edits[0];
  for (const patch of [
    { format: "v2" },
    { namespace: "other" },
    { baseline: "b".repeat(64) },
    { extra: 1 },
    { at: "2026-02-30T00:00:00Z" },
    { edits: [edit, edit] },
    ...[
      { name: "unknown" },
      { name: "absent" },
      { profile: "constructor" },
      { profile: ["large"] },
      { replicas: 1.2 },
      { replicas: "3" },
      { replicas: 5 },
      { replicas: 2 },
      { image: "unexpected" },
    ].map((value) => ({ edits: [{ ...edit, ...value }] })),
    ...[
      [null],
      ["", 0],
      [-1, 20],
      [1.5, 1],
      [1000000001, null],
      [true, null],
    ].map((budgets) => ({ budgets })),
  ])
    assert.throws(() => readDraft(desk, JSON.stringify({ ...doc, ...patch })));
  assert.throws(() => readDraft(desk, "null"));
  assert.throws(() => readDraft(desk, "{"));
});

test("긴 이름의 배포 1,000개를 한 파일에서 손실 없이 비교한다", () => {
  const items = Array.from({ length: 1000 }, (_, i) => ({
    name: "d".repeat(47) + String(i).padStart(3, "0"),
    current: { replicas: 1, profile: "small" },
  }));
  const data = { ...desk, items, maxReplicas: 30 };
  const many = new Map(
    items.map((item) => [item.name, { replicas: 30, profile: "large" }]),
  );
  const file = saveDraft(data, many, [0, 1000000000]);
  assert.ok(Buffer.byteLength(file) <= fileLimit);
  assert.deepEqual(
    forecast(data, readDraft(data, file).edits).after,
    [15000000, 15360000, 45000000, 30720000],
  );
});

import { capacity, renderCapacity } from "../app/web/capacity.js";

test("예산이 없으면 생략하고 단일 예산·상한·복합 제약은 정수 단위로 비교한다", () => {
  const plan = forecast(sample);
  const caps = (cpu, mem) => capacity(sample, plan, "first", [cpu, mem]);
  assert.equal(caps(null, null), null);
  assert.deepEqual(caps(399, null).options[0], {
    profile: "small",
    replicas: 3,
    binding: ["CPU"],
    remaining: [99, null],
  });
  assert.deepEqual(caps(null, 512).options[0], {
    profile: "small",
    replicas: 4,
    binding: ["메모리", "복제본 상한"],
    remaining: [null, 0],
  });
  assert.deepEqual(caps(5000, 6000).options[1].binding, ["복제본 상한"]);
  assert.deepEqual(caps(1000, 1100).options[1], {
    profile: "large",
    replicas: 2,
    binding: ["CPU", "메모리"],
    remaining: [0, 76],
  });
  assert.throws(() => capacity(sample, plan, "unknown", [0, 0]), RangeError);
  assert.throws(() => caps(0.1, null), RangeError);
});

test("다른 배포의 계획을 유지하고 0개 가능과 예산 초과를 구분한다", () => {
  const edits = new Map([
    ["first", { replicas: 1, profile: "small" }],
    ["second", { replicas: 3, profile: "large" }],
  ]);
  const plan = forecast(sample, edits);
  const blocked = capacity(sample, plan, "first", [1499, 1535]);
  assert.deepEqual(blocked, { exceeded: ["CPU", "메모리"], options: [] });
  assert.match(renderCapacity("first", blocked), /0개로 줄여도/);
  const none = capacity(sample, plan, "first", [1500, 1536]);
  assert.ok(none.options.every((opt) => opt.replicas === 0));
  const html = renderCapacity("<first>", none);
  assert.match(html, /최대 0개/);
  assert.doesNotMatch(html, /<button|<first>|secret/);
  assert.deepEqual(
    capacity(sample, plan, "second", [600, 640]).options[1].remaining,
    [0, 0],
  );
  assert.deepEqual(forecast(sample, edits), plan);
});

test("가용 수량과 한 개 더 많은 수량을 실제 합산식으로 대조한다", () => {
  for (const cpu of [null, 0, 100, 499, 1000, 1100, 1500, 1000000000]) {
    for (const mem of [null, 0, 127, 128, 512, 1024, 1200, 2048]) {
      if (cpu === null && mem === null) continue;
      for (const name of ["first", "second"]) {
        const fits = (profile, replicas) => {
          const result = forecast(
            sample,
            new Map([[name, { profile, replicas }]]),
          );
          return compareBudget(result, [cpu, mem]).every(
            (v) => v === null || v >= 0,
          );
        };
        const answer = capacity(sample, forecast(sample), name, [cpu, mem]);
        assert.equal(answer.options.length === 0, !fits("small", 0));
        for (const opt of answer.options) {
          assert.ok(fits(opt.profile, opt.replicas));
          if (opt.replicas < sample.maxReplicas)
            assert.ok(!fits(opt.profile, opt.replicas + 1));
        }
      }
    }
  }
});
