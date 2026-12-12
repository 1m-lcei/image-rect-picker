import assert from "node:assert/strict";
import type { Page } from "playwright";

export async function imageFile(
  page: Page,
  width = 640,
  height = 480,
  mimeType = "image/png",
) {
  const data = await page.evaluate(
    ({ width, height, mimeType }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.fillStyle = "#dce9e5";
      context.fillRect(0, 0, width, height);
      context.fillStyle = "#30665c";
      context.fillRect(width / 8, height / 8, width / 3, height / 2);
      context.fillStyle = "#f3bb6d";
      context.beginPath();
      context.arc(
        width * 0.7,
        height * 0.5,
        Math.min(width, height) / 4,
        0,
        Math.PI * 2,
      );
      context.fill();
      context.fillStyle = "#24443d";
      context.font = "24px sans-serif";
      context.fillText("Image Rect Picker", 24, height - 24);
      return canvas.toDataURL(mimeType).split(",")[1] ?? "";
    },
    { width, height, mimeType },
  );
  return {
    name: `sample.${mimeType.split("/")[1]}`,
    mimeType,
    buffer: Buffer.from(data, "base64"),
  };
}

export async function loaded(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.getElementById("viewport")?.getAttribute("aria-busy") ===
      "false",
  );
}

export async function values(page: Page): Promise<number[]> {
  return page
    .locator("#coordinates input")
    .evaluateAll((nodes) =>
      nodes.map((node) => Number((node as HTMLInputElement).value)),
    );
}

export async function setValues(page: Page, values: number[]): Promise<void> {
  for (const [i, field] of ["x", "y", "width", "height"].entries()) {
    await page.locator(`#${field}`).fill(String(values[i]));
    await page.locator(`#${field}`).press("Enter");
  }
}

export async function dragImage(
  page: Page,
  from: number[],
  to: number[],
): Promise<void> {
  const box = await page.locator("#stage").boundingBox();
  assert(box);
  // WebKit sends integer pointer coordinates; target the nearest CSS pixel.
  await page.mouse.move(
    Math.round(box.x + (from[0] ?? 0)),
    Math.round(box.y + (from[1] ?? 0)),
  );
  await page.mouse.down();
  await page.mouse.move(
    Math.round(box.x + (to[0] ?? 0)),
    Math.round(box.y + (to[1] ?? 0)),
    { steps: 5 },
  );
  await page.mouse.up();
}
