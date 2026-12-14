// 독립 실행용. 임시 디렉터리 안의 연습 공간만 조작한다.
const { chromium, firefox, webkit } = require("playwright");
const engine = process.env.NARU_BROWSER || "chromium";
const driver = [chromium, firefox, webkit].find(
  (entry) => entry.name() === engine,
);
if (!driver)
  throw new Error(
    "NARU_BROWSER는 chromium, firefox, webkit 중 하나여야 합니다.",
  );
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { mkdtemp, writeFile, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createServer } = require("node:net");
const { setTimeout: delay } = require("node:timers/promises");

async function exercise(browser, url, key, width, home) {
  const page = await browser.newPage({
    viewport: { width, height: width > 900 ? 980 : 840 },
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const click = (sel) => page.locator(sel).click();
  const fill = (sel, value) => page.locator(sel).fill(value);
  const wait = (sel) => page.locator(sel).waitFor();
  const has = (sel, text) =>
    page.locator(sel).filter({ hasText: text }).first().waitFor();
  const ok = (desc) => console.log(engine, width, desc);
  const discarded = async (close) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === "DELETE" &&
          res.url().startsWith(url + "api/plans/"),
      ),
      close(),
    ]);
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.json(), { result: "cancelled" });
    const auth = await page.evaluate(() =>
      sessionStorage.getItem("naru.session"),
    );
    const replay = await page.request.post(response.url() + "/apply", {
      headers: { Authorization: "Bearer " + auth },
      data: { phrase: "sandbox/" + name },
    });
    assert.equal(replay.status(), 409);
  };
  await page.goto(url);
  await fill("#key", key);
  await click("#access button");
  await wait("#edit");
  await click("#auto");
  await click("[data-scope=blocked]");
  assert.equal(await page.locator(".row").count(), 1);
  await fill("#query", "unknown");
  await click("#clearSearch");
  await click("[data-scope=other]");
  assert.equal(await page.locator(".row").count(), 1);
  await click("[data-scope=all]");
  await click("[data-row=image-resizer]");
  await wait("#detail .alert");
  if (width < 940)
    assert.ok((await page.locator("#detail").boundingBox()).y < 340);
  ok("로그인, 상태 필터, 검색과 선택");
  const name = "trial-" + width;
  await click("#create");
  await fill("#name", name);
  await fill("#image", "registry.example.com/team/alpha:latest");
  await click("#submit");
  await wait("#dialogError:not(:empty)");
  assert.equal(await page.locator("#apply").count(), 0);
  await fill("#image", "registry.example.com/team/alpha:1.0");
  await click("#submit");
  await wait("#apply");
  await discarded(() => click("#return"));
  await fill("#replicas", "3");
  await click("#submit");
  await wait("#apply");
  assert.equal(await page.locator('[data-row="' + name + '"]').count(), 0);
  await click("#apply");
  await has("#detail h2", name);
  await has("#verification", "최근 요청 대조 · 생성");
  await Promise.all([
    page.waitForResponse((res) => res.url().endsWith("/api/deployments/" + name)),
    click("#verifyNow"),
  ]);
  await has("#verification", "요청 세대 1");
  await click("#yaml");
  const download = async (sel) => {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      click(sel),
    ]);
    const dest = join(home, file.suggestedFilename());
    await file.saveAs(dest);
    return readFile(dest, "utf8");
  };
  const yaml = await download("#save");
  assert.match(yaml, /replicas: 3/);
  assert.ok(!yaml.includes(key));
  await page.keyboard.press("Escape");
  ok("입력 오류, 다시 편집, 생성 및 명세 저장");
  await click("#edit");
  await fill("#image", "registry.example.com/team/alpha:2.0");
  await click("#submit");
  await wait("#apply");
  await click("#apply");
  await has("#detail .image", "alpha:2.0");
  await click("#undo");
  await wait("#apply");
  await discarded(() => page.keyboard.press("Escape"));
  await has("#detail .image", "alpha:2.0");
  await click("#undo");
  await wait("#apply");
  await discarded(() => click("#close"));
  await has("#detail .image", "alpha:2.0");
  await click("#undo");
  await click("#apply");
  await has("#detail .image", "alpha:1.0");
  await has("#verification", "최근 요청 대조 · 이전 설정 복원");
  await click("#remove");
  await fill("#phrase", "not-the-target");
  await click("#apply");
  await wait("#dialogError:not(:empty)");
  // Lose the first acknowledgement after the server has revoked the ticket.
  await page.route(
    "**/api/plans/*",
    async (route) => {
      const reply = await route.fetch();
      assert.equal(reply.status(), 200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await click("#cancel");
  await has("#remaining", "취소를 확인하지 못했습니다");
  assert.ok(await page.locator("#apply").isDisabled());
  assert.equal(
    await page.evaluate(() => {
      const modal = document.getElementById("modal");
      return modal.scrollWidth > modal.clientWidth + 1;
    }),
    false,
  );
  await discarded(() => click("#cancel"));
  ok("재편집, Escape, 닫기, 취소 응답 유실 후 재시도와 무효 검토 4건");
  await wait('[data-row="' + name + '"]');
  await click("#remove");
  await fill("#phrase", "sandbox/" + name);
  await click("#apply");
  await page
    .locator('[data-row="' + name + '"]')
    .waitFor({ state: "detached" });
  ok("수정, 이전 설정 복원, 삭제 취소와 대상 확인");
  await click("#history");
  await fill("#eventName", name);
  await click("#filterEvents button");
  await wait("#events details:first-child");
  await click("#events details:first-child summary");
  await wait("#events .diff >> visible=true");
  const csv = await download("#export");
  assert.equal(csv.trim().split("\n").length, 5);
  assert.ok(!csv.includes(key) && csv.includes(name));
  await page.reload();
  await wait("#edit");
  await click("#reset");
  await fill("#resetPhrase", "sandbox");
  await click("#resetForm button[type=submit]");
  await wait("#message");
  const previous = await page.evaluate(() =>
    sessionStorage.getItem("naru.session"),
  );
  const [lock] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/session") &&
        res.request().method() === "DELETE",
    ),
    click("#lock"),
  ]);
  assert.equal(lock.status(), 200);
  const check = await page.request.get(url + "api/desk", {
    headers: { Authorization: "Bearer " + previous },
  });
  assert.equal(check.status(), 401);
  await wait("#key");
  await page.reload();
  await wait("#key");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 1,
    ),
    false,
  );
  assert.deepEqual(errors, []);
  ok("기록 필터와 CSV, 새로 고침, 초기화, 잠금");
  await page.close();
}
async function main() {
  const temp = await mkdtemp(join(tmpdir(), "naru-e2e-"));
  const key = randomBytes(32).toString("hex");
  const file = join(temp, "key");
  let browser, child;
  try {
    await writeFile(file, key, { mode: 0o600 });
    const sock = createServer().listen(0, "127.0.0.1");
    await once(sock, "listening");
    const port = sock.address().port;
    sock.close();
    await once(sock, "close");
    const url = "http://127.0.0.1:" + port + "/";
    const executable = process.env.NARU_TEST_BINARY;
    child = spawn(
      executable || process.env.NARU_PYTHON || "python",
      [
        ...(executable ? [] : ["-m", "app"]),
        "--port",
        String(port),
        "--no-browser",
      ],
      {
        env: {
          ...process.env,
          NARU_HOME: temp,
          NARU_ACCESS_FILE: file,
          NARU_MODE: "demo",
        },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    child.on("error", () => {});
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null || !child.pid)
        throw Error("웹 테스트용 Python을 확인하세요.");
      if (
        await fetch(url + "healthz")
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      if (i === 79) throw Error("서버 준비 실패");
      await delay(120);
    }
    browser = await driver.launch(
      engine === "chromium"
        ? { channel: process.env.PLAYWRIGHT_CHANNEL || undefined }
        : {},
    );
    for (const width of [1376, 390, 320])
      await exercise(browser, url, key, width, temp);
  } finally {
    if (browser) await browser.close();
    if (child?.pid && child.exitCode === null) {
      const end = once(child, "exit");
      child.kill();
      await end;
    }
    await rm(temp, { recursive: true, force: true });
  }
}
main().catch((err) => {
  console.error(
    err.name,
    err.message.slice(0, 320),
    err.stack
      .split("\n")
      .filter((line) => line.includes("browser.cjs"))
      .slice(-2),
  );
  process.exitCode = 1;
});
