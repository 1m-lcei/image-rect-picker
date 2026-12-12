import assert from "node:assert/strict";
import type { Page } from "playwright";
import { imageFile, loaded, values } from "./browser-helpers";

async function selectImage(page: Page, width = 640, height = 480) {
  await page
    .locator("#file")
    .setInputFiles(await imageFile(page, width, height));
  await loaded(page);
  await page.locator("#viewport").press("Enter");
}

export const interactionChecks = {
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
