import assert from "node:assert/strict";
import type { Page } from "playwright";
import { imageFile, loaded, values } from "./browser-helpers";

export const interactionChecks = {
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
