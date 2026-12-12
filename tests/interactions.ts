import assert from "node:assert/strict";
import type { Page } from "playwright";
import {
  dragImage,
  imageFile,
  loaded,
  setValues,
  values,
} from "./browser-helpers";

async function selectImage(page: Page, width = 640, height = 480) {
  await page
    .locator("#file")
    .setInputFiles(await imageFile(page, width, height));
  await loaded(page);
  await page.locator("#viewport").press("Enter");
}

export const interactionChecks = {
  async shortMenu(page) {
    await page.setViewportSize({ width: 640, height: 180 });
    await page.locator("#menu-trigger").click();
    const menu = page.locator("#header-menu");
    const box = await menu.boundingBox();
    assert(box && box.y >= 0 && box.y + box.height <= 180, JSON.stringify(box));
    const about = await page.locator("#about-trigger").boundingBox();
    assert(about && about.y + about.height <= box.y + box.height);
    await page.locator("#about-trigger").click();
    assert(await page.locator("#about-dialog").isVisible());
  },
  async dialogScrolling(page) {
    await page.setViewportSize({ width: 390, height: 640 });
    await page.locator("#help-trigger").click();
    const dialog = page.locator("#help-dialog");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollHeight > innerHeight,
      ),
    );
    const start = await page.evaluate(() => scrollY);
    await page.mouse.move(180, 280);
    await page.mouse.wheel(0, 220);
    await page.waitForFunction(
      () => (document.querySelector("dialog")?.scrollTop ?? 0) > 0,
    );
    await dialog.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    for (const x of [180, 1]) {
      await page.mouse.move(x, 280);
      await page.mouse.wheel(0, 220);
      // Wheel input can scroll asynchronously after mouse.wheel resolves.
      await page.waitForTimeout(200);
      assert.equal(
        await page.evaluate(() => scrollY),
        start,
        `wheel at x=${x}`,
      );
    }
  },
  async tinySelections(page) {
    await selectImage(page);
    for (const size of [1, 2, 3, 4]) {
      await setValues(page, [100, 100, size, size]);
      const middle = 100 + size / 2;
      await dragImage(page, [middle, middle], [middle + 10, middle + 10]);
      assert.deepEqual(await values(page), [110, 110, size, size]);
    }
    await selectImage(page, 3200, 2400);
    await setValues(page, [100, 100, 8, 8]);
    const stage = await page.locator("#stage").boundingBox();
    assert(stage);
    const scale = stage.width / 3200;
    const middle = 104 * scale;
    await dragImage(page, [middle, middle], [middle + 10, middle + 10]);
    const expected = 100 + Math.round(10 / scale);
    assert.deepEqual(await values(page), [expected, expected, 8, 8]);
  },
  async keyboardEdges(page) {
    await selectImage(page, 3200, 2400);
    await page.locator("#actual-size").click();
    await setValues(page, [1000, 800, 600, 400]);
    const viewport = page.locator("#viewport");
    for (const [handle, key] of [
      ["e", "Right"],
      ["w", "Left"],
      ["n", "Up"],
      ["s", "Down"],
    ] as const) {
      await viewport.evaluate((v, side) => {
        const x =
          side === "e" ? 1625 - v.clientWidth : side === "w" ? 1015 : 800;
        const y =
          side === "s" ? 1225 - v.clientHeight : side === "n" ? 815 : 740;
        v.scrollTo(x, y);
      }, handle);
      const edge = page.locator(`[data-handle="${handle}"]`);
      await edge.waitFor({ state: "visible" });
      await edge.evaluate((node) =>
        (node as HTMLElement).focus({ preventScroll: true }),
      );
      for (let i = 0; i < 2; i++) {
        await page.keyboard.press(`Shift+Arrow${key}`);
        assert(
          await edge.evaluate(
            (e) => !e.hasAttribute("hidden") && document.activeElement === e,
          ),
          handle,
        );
      }
    }
    assert.deepEqual(await values(page), [980, 780, 640, 440]);
  },
  async keyboardMove(page) {
    await selectImage(page, 3200, 2400);
    await page.locator("#actual-size").click();
    const viewport = page.locator("#viewport");
    await setValues(page, [1500, 900, 40, 40]);
    await viewport.focus();
    await page.keyboard.press("Tab");
    for (const key of ["Right", "Left", "Down", "Up"]) {
      await viewport.evaluate((v, direction) => {
        const left = direction === "Left" ? 1515 : 1565 - v.clientWidth;
        const top = direction === "Up" ? 915 : 965 - v.clientHeight;
        v.scrollTo(left, top);
      }, key);
      for (let step = 0; step < 7; step++)
        await page.keyboard.press(`Shift+Arrow${key}`);
      assert(
        await viewport.evaluate((v) => {
          const move = v.querySelector("#move:focus-visible");
          if (!move) return false;
          const r = move.getBoundingClientRect();
          const x = v.getBoundingClientRect().x + v.clientLeft;
          const y = v.getBoundingClientRect().y + v.clientTop;
          return (
            r.left >= x &&
            r.right <= x + v.clientWidth &&
            r.top >= y &&
            r.bottom <= y + v.clientHeight
          );
        }),
        key,
      );
    }
    assert.deepEqual(await values(page), [1500, 900, 40, 40]);

    await setValues(page, [500, 300, 2000, 1500]);
    await page.locator("#move").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    assert(await page.locator(".east").isVisible());
    assert(await page.locator(".south").isVisible());
    assert.deepEqual(await values(page), [510, 310, 2000, 1500]);
  },
  async toolbarZoom(page) {
    await page.setViewportSize({ width: 1440, height: 850 });
    await selectImage(page, 3200, 2400);
    await setValues(page, [1500, 1100, 200, 200]);
    for (const button of ["actual-size", "zoom-in", "zoom-out"]) {
      await page.locator(`#${button}`).click();
      assert(
        await page.locator("#selection").evaluate((node) => {
          const v = document.getElementById("viewport");
          if (!v) return false;
          const view = v.getBoundingClientRect();
          const r = node.getBoundingClientRect();
          return (
            Math.abs(
              r.x + r.width / 2 - view.x - v.clientLeft - v.clientWidth / 2,
            ) < 1 &&
            Math.abs(
              r.y + r.height / 2 - view.y - v.clientTop - v.clientHeight / 2,
            ) < 1
          );
        }),
        button,
      );
      assert.deepEqual(await values(page), [1500, 1100, 200, 200]);
    }
  },
  async dragAfterValidation(page) {
    for (const width of [640, 2200]) {
      await selectImage(page, width, 480);
      const stage = page.locator("#stage");
      const box = await stage.boundingBox();
      assert(box);
      const scale = box.width / width;
      const y = Math.round((Math.round(box.y + 100) - box.y) / scale);
      // Blur must occur on pointerdown, without a preceding Enter or Tab.
      await page.locator("#x").fill("0.5");
      await dragImage(page, [20, 100], [100, 160]);
      assert.equal((await values(page))[1], y);
      assert(await page.locator("#error").isHidden());
      await page.locator("#x").fill("0.5");
      await page.keyboard.press("Enter");
      assert(await page.locator("#error").isVisible());
      assert.deepEqual(await stage.boundingBox(), box);
      await page.locator("#x").fill("10");
      await dragImage(page, [130, 100], [210, 160]);
      assert.equal((await values(page))[1], y);
      assert.deepEqual(await stage.boundingBox(), box);
    }
  },
  async composingCoordinates(page) {
    await selectImage(page);
    const x = page.locator("#x");
    const output = page.locator("#output");
    for (const value of ["123", ""]) {
      await x.fill(value);
      for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
        await x.dispatchEvent("keydown", { key: "Enter", ...options });
        assert.equal(await output.inputValue(), "320x240+160+120");
        assert(await page.locator("#draft-hint").isVisible());
        assert(await page.locator("#error").isHidden());
      }
    }
    await x.fill("123");
    await x.press("Enter");
    assert.equal(await output.inputValue(), "320x240+123+120");
  },
  async correctInvalidCoordinates(page) {
    await selectImage(page);
    const x = page.locator("#x");
    const y = page.locator("#y");
    const error = page.locator("#error");
    await y.fill("1.5");
    await x.fill("0.5");
    await page.locator("#copy").click();
    assert(await x.evaluate((e) => e === document.activeElement));
    await x.fill("12");
    assert(await error.isVisible(), "Y is still invalid");
    await y.fill("2.5");
    assert.equal(await y.getAttribute("aria-invalid"), "true");
    await y.fill("34");
    assert(await error.isHidden());
    assert(await page.locator("#draft-hint").isVisible());
    assert.equal(await page.locator("#output").inputValue(), "320x240+12+120");
    await y.press("Enter");
    assert.equal(await page.locator("#output").inputValue(), "320x240+12+34");
  },
  async invalidDrafts(page) {
    await selectImage(page);
    for (const id of ["x", "y"]) {
      await page.locator(`#${id}`).fill("1.5");
      await page.keyboard.press("Enter");
    }
    await page.locator("#dismiss-error").click();
    await page.locator("#move").press("ArrowRight");
    assert.equal(await page.locator("#output").inputValue(), "320x240+161+120");
    assert(await page.locator("#output-hint").isVisible());
    assert.match(
      (await page.locator("#draft-hint").textContent()) ?? "",
      /X・Y/,
    );
    await page.locator("#x").fill("161");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#y").getAttribute("aria-invalid"), "true");
    assert.match(
      (await page.locator("#draft-hint").textContent()) ?? "",
      /（Y）/,
    );
    await page.locator("#y").fill("9999");
    await page.keyboard.press("Enter");
    assert(await page.locator("#draft-hint").isHidden());
    assert(await page.locator("#output-hint").isHidden());
    assert.equal(await page.locator("#y").inputValue(), "240");
    assert.match((await page.locator("#status").textContent()) ?? "", /補正/);
  },
  async touchControls(page) {
    await page.setViewportSize({ width: 320, height: 640 });
    await selectImage(page);
    const pan = page.locator("#pan");
    const copy = page.locator("#copy");
    if (
      await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)
    ) {
      for (const control of [copy, pan]) {
        const box = await control.boundingBox();
        assert(box && box.width >= 44 && box.height >= 44);
      }
      const output = await page.locator("#output").boundingBox();
      const button = await copy.boundingBox();
      assert(button && output && output.x + output.width <= button.x);
    }
    await page.emulateMedia({ forcedColors: "active" });
    await pan.tap();
    assert(
      await pan.evaluate((e) => {
        const mark = getComputedStyle(e, "::after");
        return mark.content !== "none" && mark.borderBottomStyle === "solid";
      }),
    );
    await pan.tap();
    assert.equal(
      await pan.evaluate((e) => getComputedStyle(e, "::after").content),
      "none",
    );
    await page.addStyleTag({ content: ":root { font-size: 200% }" });
    const summary = await page.locator(".file-summary").boundingBox();
    assert(summary && summary.width >= 160);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  },
  async coordinateWidth(page) {
    await selectImage(page, 48, 13000);
    await setValues(page, [0, 0, 48, 12345]);
    const height = page.locator("#height");
    for (const width of [320, 672, 920, 960, 1024, 1100]) {
      await page.setViewportSize({ width, height: 820 });
      await height.focus();
      assert.equal(await height.inputValue(), "12345");
      assert(
        await height.evaluate((i) => i.scrollWidth <= i.clientWidth),
        `Height field clips at ${width}px`,
      );
    }
  },
  async reloadSelection(page) {
    await selectImage(page);
    await page.locator("#template").fill("{x},{y}");
    assert.equal(await page.locator("#output").inputValue(), "160,120");
    await page.reload();
    assert(await page.locator("#empty").isVisible());
    for (const id of ["x", "y", "width", "height", "output"]) {
      assert.equal(await page.locator(`#${id}`).inputValue(), "");
    }
    for (const id of ["copy", "clear", "toggle-selection"]) {
      assert(await page.locator(`#${id}`).isDisabled());
    }
    assert.equal(await page.locator("#template").inputValue(), "{x},{y}");
  },
  async spaceAfterZoom(page) {
    await selectImage(page, 3200, 2400);
    await page.locator("#actual-size").click();
    const viewport = page.locator("#viewport");
    await viewport.evaluate((v) => v.scrollTo(100, 100));
    const box = await viewport.boundingBox();
    assert(box);
    // Leave focus on the toolbar, just as it is after a mouse click.
    await page.mouse.move(box.x + 250, box.y + 140);
    await page.keyboard.down("Space");
    await page.mouse.down();
    await page.mouse.move(box.x + 190, box.y + 90);
    await page.mouse.up();
    await page.keyboard.up("Space");
    assert.deepEqual(await values(page), [800, 600, 1600, 1200]);
    assert.deepEqual(
      await viewport.evaluate((v) => [v.scrollLeft, v.scrollTop]),
      [160, 150],
    );
    await page.locator("#pan").press("Space");
    assert.equal(
      await page.locator("#pan").getAttribute("aria-pressed"),
      "true",
    );
  },
  async copyResult(page) {
    await page.setViewportSize({ width: 390, height: 640 });
    await selectImage(page);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async () => {
            if (document.body.hasAttribute("data-deny"))
              throw new Error("Denied");
          },
        },
      });
    });
    const copy = page.locator("#copy");
    const result = page.locator("#copy-status");
    const status = page.locator("#status");
    const selection = await status.textContent();
    await copy.tap();
    await page.locator("#template").fill("{x},{y}");
    assert.equal(await status.textContent(), selection);
    assert(await page.locator("#copy-feedback").isHidden());
    assert.equal(await result.textContent(), "");
    await page.evaluate(() => document.body.setAttribute("data-deny", ""));
    await copy.tap();
    await result.waitFor({ state: "visible" });
    const box = await result.boundingBox();
    assert(box && box.y >= 0 && box.y + box.height <= 640);
    assert.match((await result.textContent()) ?? "", /手動/);
    assert(
      await page
        .locator("#output")
        .evaluate((e) => e === document.activeElement),
    );
    await page.locator("#template").fill("{width}");
    assert.equal(await result.textContent(), "");
    assert.equal(await status.textContent(), selection);

    // A wrapped error must not pull the image up in the middle of a drag.
    await page.setViewportSize({ width: 320, height: 820 });
    await copy.tap();
    await result.waitFor({ state: "visible" });
    await page.evaluate(() => window.scrollTo(0, 280));
    const stage = page.locator("#stage");
    const before = await stage.boundingBox();
    assert(before);
    await page.mouse.move(before.x + 15, before.y + 50);
    await page.mouse.down();
    await page.mouse.move(before.x + 45, before.y + 75);
    await page.waitForFunction(
      () =>
        (document.querySelector<HTMLInputElement>("#output")?.value ?? "") !==
        "320",
    );
    assert.deepEqual(await stage.boundingBox(), before);
    await page.mouse.up();
    assert.equal(await result.textContent(), "");
  },
  async lateCopy(page) {
    await selectImage(page);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: () =>
            new Promise<void>((resolve, reject) => {
              document.addEventListener(
                "finish-copy",
                (event) => {
                  if ((event as CustomEvent).detail) resolve();
                  else reject(new Error("Denied"));
                },
                { once: true },
              );
            }),
        },
      });
    });
    for (const success of [true, false]) {
      await page.locator("#copy").click();
      await page.locator("#clear").click();
      await page.evaluate((ok) => {
        document.dispatchEvent(new CustomEvent("finish-copy", { detail: ok }));
      }, success);
      assert.equal(
        await page.locator("#status").textContent(),
        "画像をクリアしました。",
      );
      assert(await page.locator("#copy-feedback").isHidden());
      assert(
        await page
          .locator("#file")
          .evaluate((e) => e === document.activeElement),
      );
      if (success) await selectImage(page);
    }
  },
  async themeBeforeModule(page) {
    await page.emulateMedia({ colorScheme: "light" });
    await page.route("**/*.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: "" }),
    );
    await page.evaluate(() => {
      localStorage.setItem(
        "image-rect-picker.settings",
        JSON.stringify({ version: 1, theme: "dark" }),
      );
    });
    for (const theme of [null, "system", "light", "dark"]) {
      if (theme) {
        await page.evaluate((theme) => {
          localStorage.setItem("image-rect-picker.theme.v1", theme);
        }, theme);
      }
      await page.reload();
      assert(await page.locator("#theme-toggle").isHidden());
      assert.equal(
        await page
          .locator("html")
          .evaluate((e) => getComputedStyle(e).colorScheme),
        theme === "system" ? "light dark" : (theme ?? "dark"),
      );
    }
  },
  async orientedJpeg(page) {
    const jpeg = await imageFile(page, 120, 80, "image/jpeg");
    // EXIF APP1 with a little-endian orientation tag of 6 (90 degrees clockwise).
    const orientation = Buffer.from(
      "ffe1002245786966000049492a0008000000010012010300010000000600000000000000",
      "hex",
    );
    await page.locator("#file").setInputFiles({
      ...jpeg,
      buffer: Buffer.concat([
        jpeg.buffer.subarray(0, 2),
        orientation,
        jpeg.buffer.subarray(2),
      ]),
    });
    await loaded(page);
    await page.getByRole("button", { name: "範囲を作成" }).tap();
    assert.deepEqual(await values(page), [20, 30, 40, 60]);
    assert.equal(await page.locator("#output").inputValue(), "40x60+20+30");
  },
} satisfies Record<string, (page: Page) => Promise<void>>;
