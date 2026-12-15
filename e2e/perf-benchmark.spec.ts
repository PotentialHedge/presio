import fs from "fs";
import path from "path";
import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { newSession, openController, openViewer, waitForSlide } from "./helpers";

// Comprehensive performance benchmark covering all 5 performance goals using a
// real-world 35 MB deck (53 slides, 21 HTML animations, 10 MP4 videos, 208
// attachments).
//
// Run:
//   PRESIO_BENCH=1 E2E_PDF=/Users/ben/University/rwr/taskX/taskx-presentation/presentation/slides.pdf \
//   E2E_TOTAL_SLIDES=53 E2E_FILENAME=slides \
//   npx playwright test e2e/perf-benchmark.spec.ts

const BENCH_PDF =
  process.env.PRESIO_BENCH_PDF ||
  process.env.E2E_PDF ||
  "/Users/ben/University/rwr/taskX/taskx-presentation/presentation/slides.pdf";

const VSCODE_WEBVIEW_DIR = path.resolve(process.cwd(), "vscode/dist/webview");

const MEDIA_FRAME = '[data-testid="plugin-frame-presio/media-slide"]';

function pct(values: number[], p: number): number {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

const round = (n: number, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : NaN);

async function taskDurationMs(cdp: CDPSession): Promise<number> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return (metrics.find((m) => m.name === "TaskDuration")?.value ?? 0) * 1000;
}

/**
 * Install an in-page paint probe before navigation: hooks
 * CanvasRenderingContext2D.prototype.drawImage so we know the exact
 * performance.now() timestamp whenever a slide display canvas is painted,
 * plus tracks cover mask overlays in the slide container.
 */
async function installPaintProbe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __perf: {
        paints: { t: number; epoch: number; slide: number | null; width: number; height: number }[];
        drawCount: number;
      };
    };
    w.__perf = { paints: [], drawCount: 0 };
    const orig = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      const res = (orig as (...a: unknown[]) => unknown).apply(this, args);
      const c = this.canvas;
      if (c && c.dataset && c.dataset.slideCanvas !== undefined) {
        const host = c.closest("[data-slide]") as HTMLElement | null;
        const slideAttr = host?.dataset.slide ? Number(host.dataset.slide) : null;
        w.__perf.drawCount++;
        w.__perf.paints.push({ t: performance.now(), epoch: Date.now(), slide: slideAttr, width: c.width, height: c.height });
      }
      return res;
    };
  });
}

/** Wait until the media plugin's slide frame has booted and loaded placements. */
async function waitForMediaPlugin(page: Page) {
  const frameEl = page.locator(MEDIA_FRAME).first();
  await frameEl.waitFor({ timeout: 30_000 });
  await expect
    .poll(
      async () => {
        const h = await frameEl.elementHandle();
        const f = await h?.contentFrame();
        if (!f) return false;
        return f.evaluate(() => document.querySelectorAll(".slide").length > 0).catch(() => false);
      },
      { timeout: 30_000 }
    )
    .toBe(true);
}

/**
 * Measure switching to the next slide via ArrowRight, capturing:
 * - paintMs: keydown → slide canvas painted (after rAF)
 * - mediaReadyMs: keydown → media layer ready & visible & cover mask gone (for media slides)
 * - maskPresentMs: how long any cover mask div was present on the slide container
 */
async function measureStep(
  page: Page,
  key: "ArrowRight" | "ArrowLeft",
  expectMedia: boolean,
  targetSlide?: number
): Promise<{ paintMs: number; mediaReadyMs: number | null; maskMs: number; flashed: boolean }> {
  const beforeCount = await page.evaluate(() => (window as unknown as { __perf: { drawCount: number } }).__perf.drawCount);
  const t0 = await page.evaluate(() => performance.now());

  // Start watching for cover mask divs & media frame opacity in the page
  await page.evaluate(
    ({ expectMedia, mediaSel }) => {
      const w = window as unknown as {
        __stepWatch: {
          maskFirstAt: number | null;
          maskLastAt: number | null;
          mediaVisibleAt: number | null;
          flashed: boolean;
          done: boolean;
        };
      };
      w.__stepWatch = { maskFirstAt: null, maskLastAt: null, mediaVisibleAt: null, flashed: false, done: false };
      const slideCanvas = document.querySelector("canvas[data-slide-canvas]");
      const container = (slideCanvas?.parentElement ?? document.querySelector("[data-slide]")) as HTMLElement | null;
      const poll = () => {
        if (w.__stepWatch.done) return;
        const now = performance.now();
        // Cover masks are plain divs appended inside the slide canvas container
        const masks = container ? [...container.children].filter((el) => el.tagName === "DIV") : [];
        if (masks.length > 0) {
          if (w.__stepWatch.maskFirstAt === null) w.__stepWatch.maskFirstAt = now;
          w.__stepWatch.maskLastAt = now;
        }
        if (expectMedia) {
          const frame = document.querySelector(mediaSel) as HTMLIFrameElement | null;
          const opacity = frame ? getComputedStyle(frame).opacity : "0";
          const doc = frame?.contentDocument;
          const activeSlide = doc?.querySelector(".slide:not(.ahead)");
          const items = activeSlide ? [...activeSlide.querySelectorAll(".item")] : [];
          const allReady = items.length > 0 && items.every((i) => i.classList.contains("ready"));
          if (masks.length === 0 && opacity !== "0" && !allReady && w.__stepWatch.mediaVisibleAt === null) {
            // Mask is off & frame is visible, but item is NOT ready -> placeholder/spinner flash!
            w.__stepWatch.flashed = true;
          }
          if (masks.length === 0 && opacity !== "0" && allReady) {
            w.__stepWatch.mediaVisibleAt = now;
            w.__stepWatch.done = true;
            return;
          }
        }
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    },
    { expectMedia, mediaSel: MEDIA_FRAME }
  );

  await page.keyboard.press(key);

  // Wait for canvas paint
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ prev, target }) => {
            const p = (window as unknown as { __perf: { paints: { t: number; slide: number | null }[]; drawCount: number } }).__perf;
            if (p.drawCount <= prev) return false;
            if (target !== undefined) {
              const last = p.paints[p.paints.length - 1];
              if (last && last.slide !== null && last.slide !== target) return false;
            }
            return true;
          },
          { prev: beforeCount, target: targetSlide }
        ),
      { timeout: 10_000, intervals: [5, 10, 16] }
    )
    .toBe(true);

  const paintTime = await page.evaluate(() => {
    const p = (window as unknown as { __perf: { paints: { t: number }[] } }).__perf;
    return p.paints[p.paints.length - 1]?.t ?? performance.now();
  });

  if (expectMedia) {
    await expect
      .poll(
        () =>
          page.evaluate(() => (window as unknown as { __stepWatch: { mediaVisibleAt: number | null } }).__stepWatch.mediaVisibleAt !== null),
        { timeout: 10_000, intervals: [10, 16, 25] }
      )
      .toBe(true);
  } else {
    await page.evaluate(() => {
      (window as unknown as { __stepWatch: { done: boolean } }).__stepWatch.done = true;
    });
  }

  const watch = await page.evaluate(() => (window as unknown as {
    __stepWatch: { maskFirstAt: number | null; maskLastAt: number | null; mediaVisibleAt: number | null; flashed: boolean };
  }).__stepWatch);

  return {
    paintMs: Math.max(0, paintTime - t0),
    mediaReadyMs: watch.mediaVisibleAt !== null ? Math.max(0, watch.mediaVisibleAt - t0) : null,
    maskMs: watch.maskFirstAt !== null && watch.maskLastAt !== null ? Math.max(0, watch.maskLastAt - watch.maskFirstAt) : 0,
    flashed: watch.flashed,
  };
}

test.describe.configure({ mode: "serial" });
test.skip(!process.env.PRESIO_BENCH, "benchmark: set PRESIO_BENCH=1 to run");

test("comprehensive performance benchmark on 35 MB deck", async ({ browser, request }, testInfo) => {
  test.setTimeout(300_000);
  expect(fs.existsSync(BENCH_PDF), `Missing benchmark PDF at ${BENCH_PDF}`).toBe(true);
  const results: Record<string, number> = {};

  // =========================================================================
  // GOAL 2A: LOCAL PDF UPLOAD (Home -> Share -> Controller first paint)
  // =========================================================================
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await installPaintProbe(page);
    await page.addInitScript(() => {
      localStorage.setItem("presio_controller_onboarded", "true");
    });
    await page.goto("/");
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.waitFor({ state: "attached", timeout: 15_000 });

    const tStart = Date.now();
    await fileInput.setInputFiles(BENCH_PDF);
    await page.waitForURL(/\/s\/[^/]+\/share/, { timeout: 60_000 });
    const tShare = Date.now() - tStart;

    const sessionId = page.url().match(/\/s\/([^/]+)\/share/)![1];
    // Real user path: in-app click from Share -> Controller (uses deckHandoff)
    const openBtn = page.getByRole("button", { name: /keep it local|continue without login|start presentation/i }).first();
    await openBtn.waitFor({ state: "visible", timeout: 10_000 });
    const tInAppStart = Date.now();
    await openBtn.click();
    await page.locator("canvas[data-painted]").first().waitFor({ timeout: 30_000 });
    const tInAppPaint = Date.now() - tInAppStart;
    await waitForMediaPlugin(page);
    const tInAppMedia = Date.now() - tInAppStart;

    // Cold reload path: reading 35 MB back from IndexedDB
    const tOpenStart = Date.now();
    await page.goto(`/s/${sessionId}?role=controller`);
    await page.locator("canvas[data-painted]").first().waitFor({ timeout: 30_000 });
    const tControllerPaint = Date.now() - tOpenStart;
    await waitForMediaPlugin(page);
    const tMediaReady = Date.now() - tOpenStart;

    results["2A_local_upload_to_share_ms"] = tShare;
    results["2A_local_inapp_open_to_first_paint_ms"] = tInAppPaint;
    results["2A_local_inapp_open_to_media_ready_ms"] = tInAppMedia;
    results["2A_local_open_to_first_paint_ms"] = tControllerPaint;
    results["2A_local_open_to_media_ready_ms"] = tMediaReady;
    results["2A_local_total_inapp_ms"] = tShare + tInAppPaint;
    results["2A_local_total_ms"] = tShare + tControllerPaint;

    await ctx.close();
  }

  // =========================================================================
  // GOAL 2B: REMOTE / SYNCED DECK LOAD (Unthrottled & Throttled 20 Mbps)
  // =========================================================================
  for (const mode of ["unthrottled", "throttled_20mbps"] as const) {
    const sessionId = await newSession(request);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await installPaintProbe(page);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    if (mode === "throttled_20mbps") {
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 40,
        downloadThroughput: (20 * 1024 * 1024) / 8, // 20 Mbps
        uploadThroughput: (10 * 1024 * 1024) / 8,
      });
    }
    let bytesBeforePaint = 0;
    let pdfBytesBeforePaint = 0;
    const pdfReqs = new Set<string>();
    let painted = false;
    cdp.on("Network.requestWillBeSent", (ev) => {
      if (ev.request.url.includes("/test.pdf")) pdfReqs.add(ev.requestId);
    });
    cdp.on("Network.dataReceived", (ev) => {
      if (painted) return;
      const n = ev.encodedDataLength || ev.dataLength || 0;
      bytesBeforePaint += n;
      if (pdfReqs.has(ev.requestId)) pdfBytesBeforePaint += n;
    });

    const tStart = Date.now();
    await page.goto(`/s/${sessionId}?role=viewer`);
    await page.locator("canvas[data-painted]").first().waitFor({ timeout: 60_000 });
    painted = true;
    const tPaint = Date.now() - tStart;

    results[`2B_remote_${mode}_first_paint_ms`] = tPaint;
    results[`2B_remote_${mode}_bytes_before_paint_kb`] = round(bytesBeforePaint / 1024, 0);
    results[`2B_remote_${mode}_pdf_bytes_before_paint_kb`] = round(pdfBytesBeforePaint / 1024, 0);

    await ctx.close();
  }

  // =========================================================================
  // GOAL 2C: HANDOUT LINK LOAD (Throttled 20 Mbps)
  // =========================================================================
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await installPaintProbe(page);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 40,
      downloadThroughput: (20 * 1024 * 1024) / 8,
      uploadThroughput: (10 * 1024 * 1024) / 8,
    });
    let bytesBeforePaint = 0;
    let pdfBytesBeforePaint = 0;
    const pdfReqs = new Set<string>();
    let painted = false;
    cdp.on("Network.requestWillBeSent", (ev) => {
      if (ev.request.url.includes("/test.pdf")) pdfReqs.add(ev.requestId);
    });
    cdp.on("Network.dataReceived", (ev) => {
      if (painted) return;
      const n = ev.encodedDataLength || ev.dataLength || 0;
      bytesBeforePaint += n;
      if (pdfReqs.has(ev.requestId)) pdfBytesBeforePaint += n;
    });

    await page.route("**/api/handouts/BENCH001", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "BENCH001",
          filename: "slides",
          totalSlides: 53,
          pdfUrl: "/test.pdf",
          plugins: {
            plugins: [{ id: "presio/media", url: "/plugins/media/presio-plugin.json", hash: "", manifest: {} }],
            settings: {},
          },
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      });
    });

    const tStart = Date.now();
    await page.goto("/h/BENCH001");
    await page.locator("canvas[data-painted]").first().waitFor({ timeout: 60_000 });
    painted = true;
    const tPaint = Date.now() - tStart;

    results["2C_handout_20mbps_first_paint_ms"] = tPaint;
    results["2C_handout_20mbps_bytes_before_paint_kb"] = round(bytesBeforePaint / 1024, 0);
    results["2C_handout_20mbps_pdf_bytes_before_paint_kb"] = round(pdfBytesBeforePaint / 1024, 0);

    await ctx.close();
  }

  // =========================================================================
  // GOAL 1 & GOAL 5: SLIDE SWITCHING (Normal + Heavy HTML Animations) &
  //                  CONTROLLER -> VIEWER SYNC
  // =========================================================================
  {
    const sessionId = await newSession(request);
    const presenterCtx = await browser.newContext();
    const viewerCtx = await browser.newContext();
    const viewer = await openViewer(viewerCtx, sessionId);
    await installPaintProbe(viewer);
    await viewer.reload();
    await waitForSlide(viewer);

    const controller = await openController(presenterCtx, sessionId);
    await installPaintProbe(controller);
    await controller.reload();
    await waitForSlide(controller);
    await waitForMediaPlugin(controller);
    await waitForMediaPlugin(viewer);
    // Let initial render-ahead & background stills settle briefly
    await controller.waitForTimeout(1000);

    const ctrlCdp = await presenterCtx.newCDPSession(controller);
    await ctrlCdp.send("Performance.enable");

    // 1A: Normal slides (2 -> 5, 7 -> 11)
    const normalPaint: number[] = [];
    const syncNormal: number[] = [];
    for (const target of [2, 3, 4, 5]) {
      const vBefore = await viewer.evaluate(() => (window as unknown as { __perf: { drawCount: number } }).__perf.drawCount);
      const tWall = Date.now();
      const step = await measureStep(controller, "ArrowRight", false, target);
      normalPaint.push(step.paintMs);
      await expect
        .poll(
          () =>
            viewer.evaluate(
              ({ prev, target }) => {
                const p = (window as unknown as { __perf: { paints: { slide: number | null }[]; drawCount: number } }).__perf;
                return p.drawCount > prev && p.paints[p.paints.length - 1]?.slide === target;
              },
              { prev: vBefore, target }
            ),
          { timeout: 10_000, intervals: [5, 10, 16] }
        )
        .toBe(true);
      const vEpoch = await viewer.evaluate(() => {
        const p = (window as unknown as { __perf: { paints: { epoch: number }[] } }).__perf;
        return p.paints[p.paints.length - 1]?.epoch ?? Date.now();
      });
      syncNormal.push(Math.max(0, vEpoch - tWall));
      await controller.waitForTimeout(300);
    }

    // 1B: Jump to slide 33 and step through consecutive HTML animation slides 34..42
    await controller.keyboard.press("j");
    await controller.keyboard.type("33");
    await controller.keyboard.press("Enter");
    await controller.waitForTimeout(1200);

    const animPaint: number[] = [];
    const animMediaReady: number[] = [];
    const animMask: number[] = [];
    const animTaskMs: number[] = [];
    const syncAnim: number[] = [];
    let animFlashes = 0;

    for (const target of [34, 35, 36, 37, 38, 39, 40, 41, 42]) {
      const vBefore = await viewer.evaluate(() => (window as unknown as { __perf: { drawCount: number } }).__perf.drawCount);
      const taskBefore = await taskDurationMs(ctrlCdp);
      const tWall = Date.now();
      const step = await measureStep(controller, "ArrowRight", true, target);
      const taskAfter = await taskDurationMs(ctrlCdp);
      animPaint.push(step.paintMs);
      if (step.mediaReadyMs !== null) animMediaReady.push(step.mediaReadyMs);
      animMask.push(step.maskMs);
      animTaskMs.push(taskAfter - taskBefore);
      if (step.flashed) animFlashes++;

      await expect
        .poll(
          () =>
            viewer.evaluate(
              ({ prev, target }) => {
                const p = (window as unknown as { __perf: { paints: { slide: number | null }[]; drawCount: number } }).__perf;
                return p.drawCount > prev && p.paints[p.paints.length - 1]?.slide === target;
              },
              { prev: vBefore, target }
            ),
          { timeout: 10_000, intervals: [5, 10, 16] }
        )
        .toBe(true);
      const vEpoch = await viewer.evaluate(() => {
        const p = (window as unknown as { __perf: { paints: { epoch: number }[] } }).__perf;
        return p.paints[p.paints.length - 1]?.epoch ?? Date.now();
      });
      syncAnim.push(Math.max(0, vEpoch - tWall));
      // Realistic pause between clicks (~600ms) so render-ahead has a chance
      await controller.waitForTimeout(600);
    }

    results["1_normal_paint_p50_ms"] = round(pct(normalPaint, 0.5));
    results["1_normal_paint_max_ms"] = round(Math.max(...normalPaint));
    results["1_html_anim_paint_p50_ms"] = round(pct(animPaint, 0.5));
    results["1_html_anim_paint_p95_ms"] = round(pct(animPaint, 0.95));
    results["1_html_anim_paint_max_ms"] = round(Math.max(...animPaint));
    results["1_html_anim_media_ready_p50_ms"] = round(pct(animMediaReady, 0.5));
    results["1_html_anim_media_ready_p95_ms"] = round(pct(animMediaReady, 0.95));
    results["1_html_anim_media_ready_max_ms"] = round(Math.max(...animMediaReady));
    results["1_html_anim_mask_p50_ms"] = round(pct(animMask, 0.5));
    results["1_html_anim_mask_max_ms"] = round(Math.max(...animMask));
    results["1_html_anim_flashes"] = animFlashes;
    results["1_html_anim_task_p50_ms"] = round(pct(animTaskMs, 0.5));
    results["5_sync_normal_p50_ms"] = round(pct(syncNormal, 0.5));
    results["5_sync_normal_max_ms"] = round(Math.max(...syncNormal));
    results["5_sync_anim_p50_ms"] = round(pct(syncAnim, 0.5));
    results["5_sync_anim_max_ms"] = round(Math.max(...syncAnim));

    // =========================================================================
    // GOAL 4: SMOOTH RAPID NAVIGATION (Held ArrowRight across 38 slides)
    // =========================================================================
    await controller.keyboard.press("j");
    await controller.keyboard.type("1");
    await controller.keyboard.press("Enter");
    await expect(controller.getByLabel("Current page")).toHaveValue("1", { timeout: 5_000 });
    await controller.waitForTimeout(800);

    await controller.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __framesOn: boolean };
      w.__frames = [];
      w.__framesOn = true;
      const tick = (t: number) => {
        if (!w.__framesOn) return;
        w.__frames.push(t);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const scrubTaskBefore = await taskDurationMs(ctrlCdp);
    const SCRUB_STEPS = 38; // slide 1 -> slide 39 (crosses videos + HTML animations!)
    for (let i = 0; i < SCRUB_STEPS; i++) {
      await controller.keyboard.down("ArrowRight");
      await controller.waitForTimeout(40);
    }
    await controller.keyboard.up("ArrowRight");
    const tRelease = Date.now();
    const scrubTaskAfter = await taskDurationMs(ctrlCdp);

    const frames = await controller.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __framesOn: boolean };
      w.__framesOn = false;
      return w.__frames;
    });

    const landedSlide = Number(await controller.getByLabel("Current page").inputValue());
    results["4_scrub_landed_slide"] = landedSlide;

    // Wait for final slide's canvas + media (if any) to settle
    const hasMediaOnLanded = [1, 6, 12, 15, 16, 17, 21, 23, 24, 25, 26, 27, 28, 30, 31, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 44, 50, 51].includes(landedSlide);
    if (hasMediaOnLanded) {
      await expect
        .poll(
          async () => {
            const el = controller.locator(MEDIA_FRAME).first();
            const h = await el.elementHandle();
            const f = await h?.contentFrame();
            if (!f) return false;
            return f
              .evaluate(() => {
                const s = document.querySelector(".slide:not(.ahead)");
                const items = s ? [...s.querySelectorAll(".item")] : [];
                return items.length > 0 && items.every((i) => i.classList.contains("ready"));
              })
              .catch(() => false);
          },
          { timeout: 10_000, intervals: [15, 25] }
        )
        .toBe(true);
    }
    const settleMs = Date.now() - tRelease;

    const gaps = frames.slice(1).map((t, i) => t - frames[i]);
    const span = frames.length > 1 ? frames[frames.length - 1] - frames[0] : 1;
    results["4_scrub_fps"] = round(((frames.length - 1) * 1000) / span);
    results["4_scrub_p95_frame_ms"] = round(pct(gaps, 0.95));
    results["4_scrub_max_frame_ms"] = round(Math.max(...gaps));
    results["4_scrub_task_ms"] = round(scrubTaskAfter - scrubTaskBefore);
    results["4_scrub_settle_after_release_ms"] = settleMs;

    await presenterCtx.close();
    await viewerCtx.close();
  }

  // =========================================================================
  // GOAL 3: VS CODE EXTENSION EMBED (vscode/dist/webview/preview.{js,css})
  // =========================================================================
  if (fs.existsSync(path.join(VSCODE_WEBVIEW_DIR, "preview.js"))) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await installPaintProbe(page);

    const previewJs = fs.readFileSync(path.join(VSCODE_WEBVIEW_DIR, "preview.js"));
    const previewCss = fs.readFileSync(path.join(VSCODE_WEBVIEW_DIR, "preview.css"));

    await page.route("**/__bench/vscode.html", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8">
          <link rel="stylesheet" href="/__bench/preview.css">
          <script>
            window.__vscodeMessages = [];
            window.__vscodeState = {};
            window.acquireVsCodeApi = () => ({
              postMessage: (m) => { window.__vscodeMessages.push(m); window.dispatchEvent(new CustomEvent("vscode-from-webview", { detail: m })); },
              getState: () => window.__vscodeState,
              setState: (s) => { window.__vscodeState = s; },
            });
          </script>
        </head><body style="margin:0;height:100vh"><div id="root" style="height:100%"></div><script type="module" src="/__bench/preview.js"></script></body></html>`,
      });
    });
    await page.route("**/__bench/preview.js", (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: previewJs }));
    await page.route("**/__bench/preview.css", (r) => r.fulfill({ status: 200, contentType: "text/css", body: previewCss }));

    await page.goto("/__bench/vscode.html");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __vscodeMessages: { type: string }[] }).__vscodeMessages.some((m) => m.type === "ready")), {
        timeout: 15_000,
      })
      .toBe(true);

    // Simulate extension sending the 35MB deck bytes (via fetch /test.pdf inside page to avoid Playwright CDP arg limits)
    const tDeckStart = await page.evaluate(async () => {
      const buf = await (await fetch("/test.pdf")).arrayBuffer();
      const bytes = new Uint8Array(buf);
      const t0 = performance.now();
      window.postMessage({ type: "deck", bytes, filename: "slides.pdf", id: "file:///slides.pdf" }, "*");
      return t0;
    });

    await page.locator("canvas[data-painted]").first().waitFor({ timeout: 30_000 });
    const tFirstPaint = await page.evaluate(() => performance.now());
    results["3_vscode_deck_to_first_paint_ms"] = round(tFirstPaint - tDeckStart);

    await waitForMediaPlugin(page);
    const tMedia = await page.evaluate(() => performance.now());
    results["3_vscode_deck_to_media_ready_ms"] = round(tMedia - tDeckStart);

    await page.waitForTimeout(500);
    // Measure slide switching in VS Code preview (slides 2, 3, 4)
    const vsNormal: number[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await measureStep(page, "ArrowRight", false);
      vsNormal.push(s.paintMs);
      await page.waitForTimeout(300);
    }
    results["3_vscode_switch_p50_ms"] = round(pct(vsNormal, 0.5));
    results["3_vscode_switch_max_ms"] = round(Math.max(...vsNormal));

    // Also measure the new local-file URL path (zero 35 MB IPC copy!)
    const page2 = await ctx.newPage();
    await installPaintProbe(page2);
    await page2.route("**/__bench/vscode.html", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8">
          <link rel="stylesheet" href="/__bench/preview.css">
          <script>
            window.__vscodeMessages = [];
            window.__vscodeState = {};
            window.acquireVsCodeApi = () => ({
              postMessage: (m) => { window.__vscodeMessages.push(m); },
              getState: () => window.__vscodeState,
              setState: (s) => { window.__vscodeState = s; },
            });
          </script>
        </head><body style="margin:0;height:100vh"><div id="root" style="height:100%"></div><script type="module" src="/__bench/preview.js"></script></body></html>`,
      });
    });
    await page2.route("**/__bench/preview.js", (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: previewJs }));
    await page2.route("**/__bench/preview.css", (r) => r.fulfill({ status: 200, contentType: "text/css", body: previewCss }));
    await page2.goto("/__bench/vscode.html");
    await expect
      .poll(() => page2.evaluate(() => (window as unknown as { __vscodeMessages: { type: string }[] }).__vscodeMessages.some((m) => m.type === "ready")), {
        timeout: 15_000,
      })
      .toBe(true);
    const tUrlStart = await page2.evaluate(() => {
      const t0 = performance.now();
      window.postMessage({ type: "deck", url: "/test.pdf", filename: "slides.pdf", id: "file:///slides.pdf" }, "*");
      return t0;
    });
    await page2.locator("canvas[data-painted]").first().waitFor({ timeout: 30_000 });
    const tUrlPaint = await page2.evaluate(() => performance.now());
    results["3_vscode_url_to_first_paint_ms"] = round(tUrlPaint - tUrlStart);
    await waitForMediaPlugin(page2);
    const tUrlMedia = await page2.evaluate(() => performance.now());
    results["3_vscode_url_to_media_ready_ms"] = round(tUrlMedia - tUrlStart);

    await ctx.close();
  }

  console.log(
    `\n=== Presio Performance Benchmark (35 MB / 53 slides / 21 HTML anims / 10 videos) ===\n${Object.entries(results)
      .map(([k, v]) => `  ${k.padEnd(42)} ${String(v).padStart(8)}`)
      .join("\n")}\n`
  );
  await testInfo.attach("perf-benchmark.json", { body: JSON.stringify(results, null, 2), contentType: "application/json" });
});
