import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, firefox, type Page, webkit } from "playwright";
import { createServer, preview } from "vite";

await mkdir("test-results", { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const useEdge = process.argv.includes("--edge");
const screenshots = process.argv.includes("--screenshots");
const engines = useEdge
  ? ([["edge", chromium]] as const)
  : ([
      ["chromium", chromium],
      ["firefox", firefox],
      ["webkit", webkit],
    ] as const);

async function imageFile(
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

async function loaded(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.getElementById("viewport")?.getAttribute("aria-busy") ===
      "false",
  );
}

async function values(page: Page): Promise<number[]> {
  return page
    .locator("#coordinates input")
    .evaluateAll((nodes) =>
      nodes.map((node) => Number((node as HTMLInputElement).value)),
    );
}

async function setValues(page: Page, values: number[]): Promise<void> {
  for (const [i, field] of ["x", "y", "width", "height"].entries()) {
    await page.locator(`#${field}`).fill(String(values[i]));
    await page.locator(`#${field}`).press("Enter");
  }
}

async function dragImage(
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

let failed = false;
try {
  const address = server.httpServer.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  for (const [name, engine] of engines) {
    const browser = await engine
      .launch(useEdge ? { channel: "msedge" } : {})
      .catch((error: unknown) => {
        failed = true;
        console.error(`FAIL ${name}: browser could not start`, error);
        return null;
      });
    if (!browser) continue;
    let failurePage: Page | undefined;
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        colorScheme: "light",
        locale: "ja-JP",
        hasTouch: true,
      });
      const page = await context.newPage();
      failurePage = page;
      await page.addInitScript(() => {
        const active = new Set<string>();
        const create = URL.createObjectURL.bind(URL);
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          const url = create(blob);
          active.add(url);
          document.documentElement.dataset.objectUrls = String(active.size);
          return url;
        };
        URL.revokeObjectURL = (url) => {
          revoke(url);
          active.delete(url);
          document.documentElement.dataset.objectUrls = String(active.size);
        };
        const decode = HTMLImageElement.prototype.decode;
        let decodes = 0;
        HTMLImageElement.prototype.decode = function () {
          document.documentElement.dataset.decodes = String(++decodes);
          return decode.call(this);
        };
      });
      page.setDefaultTimeout(10000);
      const errors: string[] = [];
      const external: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => {
        if (/^https?:/.test(request.url()) && !request.url().startsWith(origin))
          external.push(request.url());
      });
      // Native controls and CSS remain usable without script or anchor support.
      const nativePage = await browser.newPage({
        javaScriptEnabled: false,
        viewport: { width: 390, height: 844 },
        colorScheme: "dark",
      });
      await nativePage.route("**/*.css", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          body: (await response.text()).replaceAll(
            "anchor(",
            "unsupported-anchor(",
          ),
        });
      });
      await nativePage.goto(origin);
      await nativePage.locator("#menu-trigger").click();
      const fallbackBox = await nativePage
        .locator("#header-menu")
        .boundingBox();
      assert(fallbackBox && fallbackBox.x >= 0 && fallbackBox.y >= 0);
      assert(fallbackBox.x + fallbackBox.width <= 390);
      assert(fallbackBox.y + fallbackBox.height <= 844);
      for (const preference of ["light", "dark", "system"]) {
        await nativePage
          .locator(`input[name="theme"][value="${preference}"]`)
          .check();
        assert.equal(
          await nativePage
            .locator("html")
            .evaluate((node) => getComputedStyle(node).colorScheme),
          preference === "system" ? "light dark" : preference,
        );
      }
      await nativePage.keyboard.press("Escape");
      await nativePage.locator("#help-trigger").click();
      assert(
        await nativePage
          .locator("#help-dialog")
          .evaluate((dialog) => dialog.matches(":modal")),
      );
      await nativePage.keyboard.press("Escape");
      assert(await nativePage.locator("#help-dialog").isHidden());
      await nativePage.close();

      // Older touch browsers must still dismiss dialogs without a close button.
      const legacyPage = await context.newPage();
      await legacyPage.addInitScript(() => {
        Reflect.deleteProperty(HTMLDialogElement.prototype, "closedBy");
        Reflect.deleteProperty(
          HTMLButtonElement.prototype,
          "commandForElement",
        );
        // Suppress the browser's built-in action even when the IDL property is gone.
        document.addEventListener("click", (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("[commandfor]")
          )
            event.preventDefault();
        });
      });
      await legacyPage.route("**/", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          body: (await response.text()).replaceAll('closedby="any"', ""),
        });
      });
      await legacyPage.goto(origin);
      await legacyPage.locator("#help-trigger").tap();
      const legacyBox = await legacyPage.locator("#help-dialog").boundingBox();
      assert(legacyBox);
      await legacyPage.touchscreen.tap(legacyBox.x + 4, legacyBox.y + 4);
      assert(await legacyPage.locator("#help-dialog").isVisible());
      await legacyPage.touchscreen.tap(1, 1);
      assert(await legacyPage.locator("#help-dialog").isHidden());
      await legacyPage.locator("#menu-trigger").tap();
      await legacyPage.locator("#about-trigger").tap();
      assert(await legacyPage.locator("#about-dialog").isVisible());
      await legacyPage.keyboard.press("Escape");
      await legacyPage.waitForFunction(
        () => document.activeElement?.id === "menu-trigger",
      );
      await legacyPage.close();

      await page.goto(origin);
      assert.equal(
        await page.locator('dialog button[aria-label="閉じる"]').count(),
        0,
      );
      const menuTrigger = page.locator("#menu-trigger");
      const menu = page.locator("#header-menu");
      const themeToggle = page.locator("#theme-toggle");
      const checkTheme = async (preference: string, target: "sun" | "moon") => {
        await page.waitForFunction((target) => {
          const icon = document.querySelector(`#theme-toggle .${target}`);
          return icon && getComputedStyle(icon).display !== "none";
        }, target);
        assert(
          await themeToggle
            .locator(target === "sun" ? ".moon" : ".sun")
            .isHidden(),
        );
        assert.equal(
          await themeToggle.getAttribute("aria-label"),
          "テーマの切り替え",
        );
        assert.equal(
          await page
            .locator("html")
            .evaluate((node) => getComputedStyle(node).colorScheme),
          preference === "system" ? "light dark" : preference,
        );
        assert.equal(
          await page.locator('input[name="theme"]:checked').inputValue(),
          preference,
        );
      };
      await checkTheme("system", "moon");
      const bounds = await page
        .locator("#coordinates input, .zoom-buttons > *")
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { top, bottom } = node.getBoundingClientRect();
            return { top, bottom };
          }),
        );
      for (const box of bounds) assert.deepEqual(box, bounds[0]);
      const legends = await page
        .locator(".controls legend")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().top),
        );
      assert.equal(legends[0], legends[1]);

      // Preferences survive reload; the default template is not stored.
      const storedSettings = () =>
        page.evaluate(() =>
          JSON.parse(
            localStorage.getItem("image-rect-picker.settings") ?? "null",
          ),
        );
      assert.equal(await storedSettings(), null);
      await themeToggle.click();
      for (const template of ["{x},{y},{width},{height}", ""]) {
        await page.locator("#template").fill(template);
        await page.reload();
        await checkTheme("dark", "sun");
        assert.equal(await page.locator("#template").inputValue(), template);
        assert.deepEqual(await storedSettings(), {
          version: 1,
          template,
        });
      }
      const otherTab = await context.newPage();
      await otherTab.goto(origin);
      await page.locator("#template").fill("{x},{y}");
      await otherTab.locator("#theme-toggle").click();
      await page.reload();
      await checkTheme("system", "moon");
      assert.equal(await page.locator("#template").inputValue(), "{x},{y}");
      await Promise.all([
        page.locator("#template").fill("{width}x{height}+{x}+{y}"),
        otherTab.locator("#theme-toggle").click(),
      ]);
      await otherTab.close();
      await page.reload();
      await checkTheme("dark", "sun");
      assert.deepEqual(await storedSettings(), { version: 1 });

      // A v1 install can edit its template before changing its old theme.
      await page.evaluate(() => {
        localStorage.clear();
        localStorage.setItem(
          "image-rect-picker.settings",
          JSON.stringify({
            version: 1,
            theme: "dark",
            template: "{x2},{y2}",
          }),
        );
      });
      await page.reload();
      await checkTheme("dark", "sun");
      assert.equal(await page.locator("#template").inputValue(), "{x2},{y2}");
      await page.locator("#template").fill("{height}");
      await page.reload();
      await checkTheme("dark", "sun");
      assert.equal(await page.locator("#template").inputValue(), "{height}");
      for (const saved of [
        "broken JSON",
        "null",
        '{"version":2,"theme":"dark","template":"ignored"}',
        '{"version":1,"theme":"invalid","template":42}',
      ]) {
        await page.evaluate((saved) => {
          localStorage.setItem("image-rect-picker.settings", saved);
        }, saved);
        await page.reload();
        await checkTheme("system", "moon");
        assert.equal(
          await page.locator("#template").inputValue(),
          "{width}x{height}+{x}+{y}",
        );
      }

      await themeToggle.click();
      await checkTheme("dark", "sun");
      await page.emulateMedia({ colorScheme: "dark" });
      await checkTheme("dark", "sun");
      await themeToggle.click();
      await checkTheme("light", "moon");
      await themeToggle.click();
      await checkTheme("system", "sun");
      await page.emulateMedia({ colorScheme: "light" });
      await checkTheme("system", "moon");
      await themeToggle.press("Space");
      await checkTheme("dark", "sun");
      await themeToggle.press("Space");
      await checkTheme("system", "moon");
      await menuTrigger.click();
      await page.getByRole("radio", { name: "ライト", exact: true }).check();
      await checkTheme("light", "moon");
      assert.equal(
        await page.evaluate(() =>
          localStorage.getItem("image-rect-picker.theme.v1"),
        ),
        "light",
      );
      await page.emulateMedia({ colorScheme: "dark" });
      await checkTheme("light", "moon");
      await page.getByRole("radio", { name: "ダーク", exact: true }).check();
      await checkTheme("dark", "sun");
      await page
        .getByRole("radio", { name: "ダーク", exact: true })
        .press("ArrowLeft");
      await checkTheme("light", "moon");
      await page.getByRole("radio", { name: "システム" }).check();
      await checkTheme("system", "sun");
      await page.emulateMedia({ colorScheme: "light" });
      await checkTheme("system", "moon");
      await page.keyboard.press("Escape");
      assert(await menu.isHidden());
      await menuTrigger.press("Enter");
      await page.keyboard.press("Tab");
      assert(
        await page
          .getByRole("radio", { name: "システム" })
          .evaluate((node) => node === document.activeElement),
      );
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      const about = page.locator("#about-dialog");
      assert(await about.evaluate((node) => node.matches(":modal")));
      assert.match(
        await about.ariaSnapshot(),
        /heading "このサイトについて" \[level=2\]/,
      );
      assert(await menu.isHidden());
      await page.locator("#template").evaluate((node) => node.focus());
      assert(
        await about.evaluate((node) => node.contains(document.activeElement)),
      );
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press("Tab");
        assert(
          await about.evaluate(
            (node) =>
              node.contains(document.activeElement) ||
              document.activeElement === document.body,
          ),
        );
      }
      assert.equal(
        await about.getByRole("link", { name: "連絡先" }).getAttribute("href"),
        "https://x.com/1m_lcei",
      );
      assert.equal(
        await about.getByRole("link", { name: "GitHub" }).getAttribute("href"),
        "https://github.com/1m-lcei/image-rect-picker",
      );
      const pinboard = about.getByRole("link", { name: "ポータルサイト" });
      assert.equal(
        await about.locator(".about-links a").first().getAttribute("href"),
        "https://1m-lcei.github.io/",
      );
      assert.equal(
        await pinboard.getAttribute("href"),
        "https://1m-lcei.github.io/",
      );
      assert.equal(await pinboard.getAttribute("target"), "_blank");
      assert.equal(await pinboard.getAttribute("rel"), "noopener noreferrer");
      assert.match(
        (await pinboard.locator("svg use").getAttribute("href")) ?? "",
        /(?:^|\/)icons\.svg#home$/,
      );
      const contact = about.getByRole("link", { name: "連絡先" });
      const pinboardBox = await pinboard.boundingBox();
      const contactBox = await contact.boundingBox();
      assert(pinboardBox && contactBox && pinboardBox.x < contactBox.x);
      await pinboard.focus();
      await page.keyboard.press("Tab");
      const tabbedToContact = await contact.evaluate(
        (node) => node === document.activeElement,
      );
      // WebKit may skip links in Tab order under the host keyboard preference.
      if (!tabbedToContact) assert.equal(name, "webkit");
      await pinboard.evaluate((node) => {
        node.addEventListener(
          "click",
          (event) => {
            event.preventDefault();
            document.documentElement.dataset.pinboardKeyboardActivated = "true";
          },
          { once: true },
        );
      });
      await pinboard.focus();
      await page.keyboard.press("Enter");
      assert.equal(
        await page
          .locator("html")
          .getAttribute("data-pinboard-keyboard-activated"),
        "true",
      );
      const lightSurface = await about.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      );
      await page.emulateMedia({ colorScheme: "dark" });
      assert(await pinboard.isVisible());
      assert.notEqual(
        await about.evaluate((node) => getComputedStyle(node).backgroundColor),
        lightSurface,
      );
      if (screenshots)
        await page.screenshot({ path: `test-results/${name}-about-dark.png` });
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForFunction(() =>
        [
          ...document.querySelectorAll<SVGUseElement>(".about-links svg use"),
        ].every((node) => node.getBBox().width > 0),
      );
      if (screenshots)
        await page.screenshot({ path: `test-results/${name}-about.png` });
      await page.keyboard.press("Escape");
      assert(await about.isHidden());
      await page.waitForFunction(
        () => document.activeElement?.id === "menu-trigger",
      );
      const helpTrigger = page.locator("#help-trigger");
      const help = page.locator("#help-dialog");
      await helpTrigger.press("Space");
      assert(await help.evaluate((node) => node.matches(":modal")));
      const helpBox = await help.boundingBox();
      assert(helpBox);
      await page.mouse.click(helpBox.x + 4, helpBox.y + 4);
      assert(await help.isVisible());
      await page.mouse.click(1, 1);
      assert(await help.isHidden());
      await page.waitForFunction(
        () => document.activeElement?.id === "help-trigger",
      );
      await helpTrigger.click();
      await page.keyboard.press("Escape");
      assert(await help.isHidden());
      assert(await page.locator("#empty").isVisible());
      assert(await page.locator("#copy").isDisabled());
      const file = await imageFile(page);
      let fileChoosers = 0;
      page.on("filechooser", () => fileChoosers++);
      await page.locator("#file").focus();
      const chooser = page.waitForEvent("filechooser");
      await page.keyboard.press("Enter");
      await (await chooser).setFiles(file);
      await loaded(page);
      assert(await page.locator("#image").isVisible());
      assert(await page.locator("#error").isHidden());
      // The whole file panel opens the picker, except its clear button.
      for (const target of [
        ".file-panel",
        "#choose-image svg",
        "#image-name",
        "#file-hint",
      ]) {
        const box = await page.locator(target).boundingBox();
        assert(box);
        const picker = page.waitForEvent("filechooser");
        await page.mouse.click(box.x + 3, box.y + box.height / 2);
        await (await picker).setFiles(file);
        await loaded(page);
      }
      assert.equal(fileChoosers, 5);
      await page.locator("#pan").click();
      await page.locator("#clear svg").click();
      assert(await page.locator("#empty").isVisible());
      assert.equal(
        await page.locator("#pan").getAttribute("aria-pressed"),
        "false",
      );
      assert(
        await page
          .locator("#file")
          .evaluate((node) => node === document.activeElement),
      );
      const clearBox = await page.locator("#clear").boundingBox();
      assert(clearBox);
      await page.mouse.click(
        clearBox.x + clearBox.width / 2,
        clearBox.y + clearBox.height / 2,
      );
      assert.equal(fileChoosers, 5);
      await page.locator("#file").setInputFiles(file);
      await loaded(page);
      assert(await page.locator("#selection").isHidden());
      assert(await page.locator("#copy").isDisabled());
      assert(await page.locator("#x").isDisabled());
      assert.equal(await page.locator("#output").inputValue(), "");
      assert.equal(await page.locator("#x").inputValue(), "");
      await page.locator("#actual-size").click();
      await page.locator("#pan").click();
      await dragImage(page, [10, 10], [110, 90]);
      assert(await page.locator("#selection").isHidden());
      await page.locator("#file").setInputFiles(file);
      await loaded(page);
      assert.equal(
        await page.locator("#pan").getAttribute("aria-pressed"),
        "false",
      );
      await page.locator("#actual-size").click();
      const unselectedStage = await page.locator("#stage").boundingBox();
      assert(unselectedStage);
      await page.mouse.click(unselectedStage.x + 10, unselectedStage.y + 10);
      assert(await page.locator("#selection").isHidden());
      await page.mouse.down();
      await page.mouse.move(unselectedStage.x + 110, unselectedStage.y + 90);
      assert(await page.locator("#selection").isVisible());
      await page.keyboard.press("Escape");
      await page.mouse.up();
      assert(await page.locator("#selection").isHidden());
      assert.equal(await page.locator("#output").inputValue(), "");
      await dragImage(page, [10, 10], [110, 90]);
      assert.deepEqual(await values(page), [10, 10, 100, 80]);
      assert(await page.locator("#copy").isEnabled());
      await page.locator("#file").setInputFiles(file);
      await loaded(page);
      assert(await page.locator("#selection").isHidden());
      assert.equal(await page.locator("#x").inputValue(), "");
      await page.locator("#viewport").press("Enter");
      assert.deepEqual(await values(page), [160, 120, 320, 240]);
      assert.equal(
        await page.locator("#output").inputValue(),
        "320x240+160+120",
      );
      await page.locator("#actual-size").click();

      await setValues(page, [40, 30, 200, 120]);
      await page.locator("#move").focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Shift+ArrowDown");
      assert.deepEqual(await values(page), [41, 40, 200, 120]);
      for (const [handle, key] of [
        ["n", "ArrowDown"],
        ["s", "ArrowDown"],
        ["w", "ArrowRight"],
        ["e", "ArrowRight"],
      ]) {
        await page.locator(`[data-handle="${handle}"]`).focus();
        await page.keyboard.press(key ?? "");
      }
      assert.deepEqual(await values(page), [42, 41, 200, 120]);
      await page.locator("#x").fill("1.5");
      await page.locator("#x").press("Enter");
      assert(await page.locator("#error").isVisible());
      assert.equal(await page.locator("#output").inputValue(), "200x120+42+41");
      await page.locator("#x").fill("42");
      await page.locator("#x").press("Enter");

      await page.locator("#x").fill("35");
      await dragImage(page, [10, 10], [10, 10]);
      assert.deepEqual(await values(page), [35, 41, 200, 120]);
      await page.locator("#x").fill("100");
      await dragImage(page, [150, 100], [170, 115]);
      assert.deepEqual(await values(page), [120, 56, 200, 120]);
      await page.locator("#x").fill("99");
      await page.locator("#x").fill("120");
      await dragImage(page, [170, 115], [180, 125]);
      assert.deepEqual(await values(page), [130, 66, 200, 120]);

      const deselect = page.getByRole("button", { name: "選択を解除" });
      const create = page.getByRole("button", { name: "範囲を作成" });
      await setValues(page, [0, 0, 640, 480]);
      assert.deepEqual(await values(page), [0, 0, 640, 480]);
      await page.locator("#width").fill("1.5");
      await page.locator("#width").press("Enter");
      assert(await page.locator("#error").isVisible());
      const imageUrl = await page.locator("#image").getAttribute("src");
      await deselect.click();
      assert(await create.isEnabled());
      assert(await page.locator("#x").isDisabled());
      assert(await page.locator("#selection").isHidden());
      assert(await page.locator("#error").isHidden());
      assert.equal(await page.locator("#width").inputValue(), "");
      assert.equal(await page.locator("#output").inputValue(), "");
      assert(await page.locator("#copy").isDisabled());
      assert.equal(await page.locator("#image").getAttribute("src"), imageUrl);
      assert.equal(await page.locator("#zoom-value").textContent(), "100%");
      await dragImage(page, [10, 10], [110, 90]);
      assert.deepEqual(await values(page), [10, 10, 100, 80]);

      await page.locator("#height").focus();
      await page.keyboard.press("Tab");
      assert(
        await deselect.evaluate((node) => node === document.activeElement),
      );
      await page.keyboard.press("Space");
      assert(await page.locator("#selection").isHidden());
      await page.keyboard.press("Enter");
      assert.deepEqual(await values(page), [160, 120, 320, 240]);

      await page.locator("#x").fill("0.5");
      await page.locator("#x").press("Enter");
      assert(await page.locator("#error").isVisible());
      await dragImage(page, [10, 10], [110, 90]);
      assert.deepEqual(await values(page), [10, 10, 100, 80]);
      assert(await page.locator("#error").isHidden());
      assert.equal(await page.locator("#x").getAttribute("aria-invalid"), null);
      await dragImage(page, [220, 160], [150, 110]);
      assert.deepEqual(await values(page), [150, 110, 70, 50]);
      await dragImage(page, [30, 30], [30, 30]);
      assert.deepEqual(await values(page), [150, 110, 70, 50]);
      await dragImage(page, [180, 135], [200, 145]);
      assert.deepEqual(await values(page), [170, 120, 70, 50]);
      await dragImage(page, [170, 145], [190, 145]);
      assert.deepEqual(await values(page), [190, 120, 50, 50]);

      // Small selections leave room to move and to grab each edge.
      await setValues(page, [190, 120, 8, 8]);
      await dragImage(page, [194, 124], [204, 134]);
      assert.deepEqual(await values(page), [200, 130, 8, 8]);
      for (const [from, to, expected] of [
        [
          [204, 130],
          [204, 120],
          [200, 120, 8, 18],
        ],
        [
          [204, 138],
          [204, 148],
          [200, 130, 8, 18],
        ],
        [
          [200, 134],
          [190, 134],
          [190, 130, 18, 8],
        ],
        [
          [208, 134],
          [218, 134],
          [200, 130, 18, 8],
        ],
      ] as const) {
        await dragImage(page, [...from], [...to]);
        assert.deepEqual(await values(page), [...expected]);
        await setValues(page, [200, 130, 8, 8]);
      }
      await setValues(page, [190, 120, 50, 50]);

      // Real pointer capture, followed by cancellation and Escape.
      for (const cancel of ["pointercancel", "Escape"]) {
        const before = await values(page);
        await page.locator("#stage").evaluate((node) => {
          node.addEventListener(
            "pointerdown",
            (event) => {
              (node as HTMLElement).dataset.pointer = String(
                (event as PointerEvent).pointerId,
              );
            },
            { once: true },
          );
        });
        const box = await page.locator("#move").boundingBox();
        assert(box);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        const client = {
          clientX: Math.round(box.x + box.width / 2 + 30),
          clientY: Math.round(box.y + box.height / 2 + 15),
        };
        await page.mouse.move(client.clientX, client.clientY);
        assert.equal(
          await page.locator("#viewport").evaluate((node, client) => {
            const selection = document.getElementById("selection");
            if (!selection) throw new Error("Missing selection");
            const observer = new MutationObserver(() => {});
            observer.observe(selection, { attributes: true, subtree: true });
            const pointerId = Number(
              document.getElementById("stage")?.dataset.pointer,
            );
            for (let i = 0; i < 3; i++) {
              node.dispatchEvent(
                new PointerEvent("pointermove", { ...client, pointerId }),
              );
            }
            const changes = observer.takeRecords().length;
            observer.disconnect();
            return changes;
          }, client),
          0,
          "An unchanged rectangle does not rewrite the selection or handles",
        );
        if (cancel === "Escape") await page.keyboard.press("Escape");
        else
          await page.locator("#stage").evaluate((node) =>
            node.dispatchEvent(
              new PointerEvent("pointercancel", {
                pointerId: Number((node as HTMLElement).dataset.pointer),
                bubbles: true,
              }),
            ),
          );
        await page.mouse.up();
        assert.deepEqual(await values(page), before);
      }

      await page
        .locator("#template")
        .fill("{x},{y},{width},{height},{x2},{y2},{x},<b>{unknown}</b>");
      assert.equal(
        await page.locator("#output").inputValue(),
        "190,120,50,50,240,170,190,<b>{unknown}</b>",
      );
      assert.equal(await page.locator("b").count(), 0);
      // Test both clipboard outcomes without OS clipboard permissions.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              if (document.body.hasAttribute("data-deny-copy"))
                throw new Error("Denied");
              document.body.dataset.copied = text;
            },
          },
        });
      });
      const x = page.locator("#x");
      const copiedText = () => page.locator("body").getAttribute("data-copied");
      for (const value of ["0.5", "", "-"]) {
        if (value === "-") {
          await x.fill("");
          await x.press("-");
          assert(
            await x.evaluate(
              (input: HTMLInputElement) => input.validity.badInput,
            ),
          );
        } else await x.fill(value);
        await page.locator("#copy").click();
        assert.equal(await copiedText(), null);
        assert.equal(await x.getAttribute("aria-invalid"), "true");
      }
      // Another edit and a zoom redraw must preserve the invalid coordinate.
      await page.locator("#y").fill("121");
      await page.locator("#y").press("Enter");
      await page.locator("#actual-size").click();
      await page.locator("#copy").click();
      assert.equal(await copiedText(), null);
      await page.locator("#y").fill("120");
      await x.fill("191");
      await page.locator("#copy").click();
      const corrected = "191,120,50,50,241,170,191,<b>{unknown}</b>";
      assert.equal(await copiedText(), corrected);
      const template = page.locator("#template");
      const previousTemplate = await template.inputValue();
      await template.fill("");
      assert(await page.locator("#copy").isDisabled());
      await page.locator("#copy").click({ force: true });
      assert.equal(await copiedText(), corrected);
      await template.fill(previousTemplate);
      await x.fill("190");
      await page.locator("#copy").click();
      assert.equal(
        await copiedText(),
        await page.locator("#output").inputValue(),
      );
      const copyFeedback = page.locator("#copy-feedback");
      assert.equal(await copyFeedback.textContent(), "コピーしました");
      assert(await copyFeedback.isVisible());
      for (const preference of ["dark", "light"]) {
        await page.locator("#menu-trigger").click();
        await page
          .locator(`input[name="theme"][value="${preference}"]`)
          .check();
        await page.keyboard.press("Escape");
        await page.locator("#copy").click();
        const colors = await copyFeedback.evaluate((node) => {
          const style = getComputedStyle(node);
          return {
            scheme: style.colorScheme,
            background: style.backgroundColor,
            text: style.color,
            arrow: getComputedStyle(node, "::after").borderTopColor,
          };
        });
        assert.equal(colors.scheme, preference);
        assert.equal(colors.arrow, colors.background);
        assert(
          colors.background
            .match(/\d+/g)
            ?.every((value) =>
              preference === "light"
                ? Number(value) > 200
                : Number(value) < 100,
            ),
          "The bubble background follows the selected theme",
        );
        assert(
          colors.text
            .match(/\d+/g)
            ?.every((value) =>
              preference === "light"
                ? Number(value) < 100
                : Number(value) > 200,
            ),
        );
        if (screenshots)
          await page.screenshot({
            path: `test-results/${name}-copy-${preference}.png`,
          });
      }
      await page.locator("#copy").click();
      for (const time of [1200, 1700]) {
        const opacity = await copyFeedback.evaluate((node, time) => {
          const animation = node.getAnimations()[0];
          if (!animation) throw new Error("Missing copy feedback animation");
          animation.pause();
          animation.currentTime = time;
          return Number(getComputedStyle(node).opacity);
        }, time);
        assert(time === 1200 ? opacity === 1 : opacity > 0 && opacity < 1);
        await page.locator("#copy").click();
        assert(
          await copyFeedback.evaluate((node) =>
            node
              .getAnimations()
              .some((animation) => Number(animation.currentTime) < 1200),
          ),
          "Repeated copy restarts the animation",
        );
        assert.equal(
          await copyFeedback.evaluate((node) => getComputedStyle(node).opacity),
          "1",
          "Repeated copy restores full opacity",
        );
      }
      // Keep one real-time completion check, including animationend cleanup.
      await copyFeedback.evaluate((node) => {
        for (const animation of node.getAnimations()) animation.play();
      });
      await copyFeedback.waitFor({ state: "hidden" });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.locator("#copy").click();
      assert.equal(
        await copyFeedback.evaluate(
          (node) => getComputedStyle(node).animationDuration,
        ),
        "0.001s",
      );
      await copyFeedback.waitFor({ state: "hidden" });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.locator("#copy").click();
      await copyFeedback.waitFor({ state: "visible" });
      await page.evaluate(() =>
        document.body.setAttribute("data-deny-copy", ""),
      );
      await page.locator("#copy").click();
      await page.waitForFunction(() => document.activeElement?.id === "output");
      assert(
        await copyFeedback.isHidden(),
        "Failed copy must not show success",
      );
      assert.equal(
        await page
          .locator("#output")
          .evaluate((node) => (node as HTMLInputElement).selectionEnd),
        (await page.locator("#output").inputValue()).length,
      );
      const status = page.locator("#status[role=status]");
      assert(
        (await status.textContent())?.includes("自動コピーできませんでした"),
      );
      await page.evaluate(() =>
        document.body.removeAttribute("data-deny-copy"),
      );
      await page.locator("#copy").click();
      assert.equal(await status.textContent(), "コピーしました");

      for (const invalid of [
        {
          name: "bad.svg",
          mimeType: "image/svg+xml",
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        },
        {
          name: "broken.png",
          mimeType: "image/png",
          buffer: Buffer.from("broken"),
        },
        {
          name: "disguised.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
          ),
        },
      ]) {
        await page.locator("#file").setInputFiles(invalid);
        await loaded(page);
        assert(await page.locator("#error").isVisible());
        assert.deepEqual(await values(page), [190, 120, 50, 50]);
        assert.equal(
          await page.locator("html").getAttribute("data-object-urls"),
          "1",
        );
      }

      {
        const oversized = Buffer.from(file.buffer.subarray(0, 33));
        oversized.writeUInt32BE(10000, 16);
        oversized.writeUInt32BE(5001, 20);
        const decodes = await page.locator("html").getAttribute("data-decodes");
        await page.locator("#file").setInputFiles({
          name: "oversized.png",
          mimeType: "image/png",
          buffer: oversized,
        });
        await loaded(page);
        assert.equal(
          await page.locator("html").getAttribute("data-decodes"),
          decodes,
        );
        assert.match(
          (await page.locator("#error-text").textContent()) ?? "",
          /50メガピクセル/,
        );
        assert.deepEqual(await values(page), [190, 120, 50, 50]);
        assert.equal(
          await page.locator("html").getAttribute("data-object-urls"),
          "1",
        );
      }

      // JPEG/WebP/GIF/BMP decode through the same loader.
      const bmp = Buffer.alloc(58);
      bmp.write("BM");
      bmp.writeUInt32LE(58, 2);
      bmp.writeUInt32LE(54, 10);
      bmp.writeUInt32LE(40, 14);
      bmp.writeInt32LE(1, 18);
      bmp.writeInt32LE(1, 22);
      bmp.writeUInt16LE(1, 26);
      bmp.writeUInt16LE(24, 28);
      const largeBmp = Buffer.alloc(54 + 4000 * 2000 * 3);
      bmp.copy(largeBmp);
      largeBmp.writeUInt32LE(largeBmp.length, 2);
      largeBmp.writeInt32LE(4000, 18);
      largeBmp.writeInt32LE(2000, 22);
      for (const supported of [
        { name: "over-20MiB.bmp", mimeType: "image/bmp", buffer: largeBmp },
        await imageFile(page, 32, 24, "image/jpeg"),
        await imageFile(page, 32, 24, "image/webp"),
        {
          name: "tiny.gif",
          mimeType: "image/gif",
          buffer: Buffer.from(
            "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
            "base64",
          ),
        },
        { name: "tiny.bmp", mimeType: "image/bmp", buffer: bmp },
      ]) {
        await page.locator("#file").setInputFiles(supported);
        await loaded(page);
        assert.equal(await page.locator("#error").isVisible(), false);
        assert.equal(
          await page.locator("#image-name").textContent(),
          supported.name,
        );
      }
      assert(await page.locator("#selection").isHidden());
      await page.locator("#viewport").press("Enter");
      assert.deepEqual(await values(page), [0, 0, 1, 1]);

      await page.locator("#file").setInputFiles(file);
      await loaded(page);
      await page.locator("#file").setInputFiles(file);
      await loaded(page);
      assert(await page.locator("#selection").isHidden());
      assert.equal(await page.locator("#output").inputValue(), "");
      const drop = async (count: number) => {
        await page.locator("#viewport").evaluate(
          (node, { base64, count }) => {
            const bytes = Uint8Array.from(atob(base64), (character) =>
              character.charCodeAt(0),
            );
            const transfer = new DataTransfer();
            for (let i = 0; i < count; i++)
              transfer.items.add(
                new File([bytes], "drop.png", { type: "image/png" }),
              );
            node.dispatchEvent(
              new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                dataTransfer: transfer,
              }),
            );
          },
          { base64: file.buffer.toString("base64"), count },
        );
        await loaded(page);
      };
      await drop(2);
      assert(await page.locator("#error").isVisible());
      await drop(1);
      assert.equal(await page.locator("#image-name").textContent(), "drop.png");

      // Hold a decode: only the latest waiting file may start after it finishes.
      await page.evaluate(() => {
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function () {
          const ready = decode.call(this).then(
            () => null,
            (error: unknown) => error,
          );
          return new Promise<void>((resolve, reject) => {
            const release = document.createElement("button");
            release.className = "release-decode";
            release.dataset.src = this.src;
            release.onclick = () => {
              void ready.then((error) => (error ? reject(error) : resolve()));
              release.remove();
            };
            document.body.append(release);
          });
        };
      });
      await page.locator("#file").setInputFiles({ ...file, name: "old.png" });
      await page.locator(".release-decode").waitFor({ state: "attached" });
      const oldSource = await page
        .locator(".release-decode")
        .getAttribute("data-src");
      const beforeQueued = Number(
        await page.locator("html").getAttribute("data-decodes"),
      );
      await page
        .locator("#file")
        .setInputFiles({ ...file, name: "skipped.png" });
      await page.locator("#file").setInputFiles({ ...file, name: "new.png" });
      assert.equal(await page.locator(".release-decode").count(), 1);
      assert.equal(
        Number(await page.locator("html").getAttribute("data-decodes")),
        beforeQueued,
      );
      await page
        .locator(".release-decode")
        .evaluate((node) => (node as HTMLButtonElement).click());
      await page.waitForFunction((oldSource) => {
        const release =
          document.querySelector<HTMLButtonElement>(".release-decode");
        return release && release.dataset.src !== oldSource;
      }, oldSource);
      assert.equal(
        Number(await page.locator("html").getAttribute("data-decodes")),
        beforeQueued + 1,
      );
      await page
        .locator(".release-decode")
        .evaluate((node) => (node as HTMLButtonElement).click());
      await loaded(page);
      await page.waitForFunction(
        () => document.documentElement.dataset.objectUrls === "1",
      );
      assert.equal(await page.locator("#image-name").textContent(), "new.png");
      // A failed active decode must still release the next waiting image.
      await page.locator("#file").setInputFiles({
        ...file,
        name: "broken-pixels.png",
        buffer: file.buffer.subarray(0, 33),
      });
      await page.locator(".release-decode").waitFor({ state: "attached" });
      const failedSource = await page
        .locator(".release-decode")
        .getAttribute("data-src");
      await page
        .locator("#file")
        .setInputFiles({ ...file, name: "recovered.png" });
      assert.equal(await page.locator("#image-name").textContent(), "new.png");
      await page
        .locator(".release-decode")
        .evaluate((node) => (node as HTMLButtonElement).click());
      await page.waitForFunction((source) => {
        const release =
          document.querySelector<HTMLButtonElement>(".release-decode");
        return release && release.dataset.src !== source;
      }, failedSource);
      await page
        .locator(".release-decode")
        .evaluate((node) => (node as HTMLButtonElement).click());
      await loaded(page);
      assert.equal(
        await page.locator("#image-name").textContent(),
        "recovered.png",
      );
      assert(await page.locator("#error").isHidden());
      assert.equal(
        await page.locator("html").getAttribute("data-object-urls"),
        "1",
      );
      await page
        .locator("#file")
        .setInputFiles({ ...file, name: "cancelled.png" });
      await page.locator(".release-decode").waitFor({ state: "attached" });
      await page
        .locator("#file")
        .setInputFiles({ ...file, name: "cancelled-pending.png" });
      const beforeClear = await page
        .locator("html")
        .getAttribute("data-decodes");
      await page.locator("#clear").click();
      await page
        .locator(".release-decode")
        .evaluate((node) => (node as HTMLButtonElement).click());
      await page.waitForFunction(
        () => document.documentElement.dataset.objectUrls === "0",
      );
      assert(await page.locator("#empty").isVisible());
      assert.equal(
        await page.locator("html").getAttribute("data-decodes"),
        beforeClear,
      );
      assert.equal(
        await page.locator("#template").inputValue(),
        "{x},{y},{width},{height},{x2},{y2},{x},<b>{unknown}</b>",
      );
      await page.reload();

      assert.equal(
        await page.locator("#template").inputValue(),
        "{x},{y},{width},{height},{x2},{y2},{x},<b>{unknown}</b>",
      );
      assert(await page.locator("#empty").isVisible());

      const blockedPage = await context.newPage();
      blockedPage.on("pageerror", (error) => errors.push(error.message));
      await blockedPage.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Storage blocked", "SecurityError");
          },
        });
      });
      await blockedPage.goto(origin);
      await blockedPage.locator("#theme-toggle").click();
      await blockedPage.locator("#template").fill("{width},{height}");
      await blockedPage.locator("#file").setInputFiles(file);
      await loaded(blockedPage);
      await blockedPage.locator("#viewport").press("Enter");
      assert.equal(
        await blockedPage.locator("#output").inputValue(),
        "320,240",
      );
      assert(await blockedPage.locator("#image").isVisible());
      await blockedPage.close();

      // Large image: scrolling and zooming must not change original coordinates.
      const large = await imageFile(page, 3200, 2400);
      await page.setViewportSize({ width: 1440, height: 850 });
      await page.locator("#file").setInputFiles(large);
      await loaded(page);
      await page.locator("#actual-size").click();
      await page.locator("#viewport").evaluate((node) => node.scrollTo(0, 0));
      assert(
        await page
          .locator("#viewport")
          .evaluate((node) => node.clientHeight < 600),
        "The default rectangle starts below the viewport",
      );
      await page.locator("#viewport").press("Enter");
      assert.deepEqual(await values(page), [800, 600, 1600, 1200]);
      assert(
        await page.locator("#viewport").evaluate((node) => {
          const move = node.querySelector("#move:focus-visible");
          if (!move) return false;
          const box = move.getBoundingClientRect();
          const frame = node.getBoundingClientRect();
          const top = frame.top + node.clientTop;
          const bottom = Math.min(top + node.clientHeight, innerHeight);
          const left = frame.left + node.clientLeft;
          const right = Math.min(left + node.clientWidth, innerWidth);
          return (
            box.top > Math.max(top, 0) &&
            box.top < bottom &&
            box.left < right &&
            box.right > Math.max(left, 0)
          );
        }),
        "The initial selection has a focused edge inside the viewport",
      );
      await page.setViewportSize({ width: 1440, height: 1000 });
      await setValues(page, [300, 250, 400, 300]);
      await page.locator("#viewport").evaluate((node) => {
        node.scrollLeft = 200;
        node.scrollTop = 150;
      });
      const beforeZoom = await values(page);
      const workspace = await page.locator("#viewport").boundingBox();
      assert(workspace);
      const anchor = { x: workspace.x + 300, y: workspace.y + 200 };
      const beforeBox = await page.locator("#stage").boundingBox();
      assert(beforeBox);
      await page.mouse.move(anchor.x, anchor.y);
      await page.mouse.wheel(0, -100);
      await page.waitForFunction(
        () => document.getElementById("zoom-value")?.textContent === "110%",
      );
      assert.deepEqual(await values(page), beforeZoom);
      const afterBox = await page.locator("#stage").boundingBox();
      assert(afterBox);
      assert(
        Math.abs((anchor.x - afterBox.x) / 1.1 - (anchor.x - beforeBox.x)) < 1,
      );
      assert(
        Math.abs((anchor.y - afterBox.y) / 1.1 - (anchor.y - beforeBox.y)) < 1,
      );
      await dragImage(page, [350 * 1.1, 300 * 1.1], [370 * 1.1, 310 * 1.1]);
      assert.deepEqual(await values(page), [320, 260, 400, 300]);
      const zoomText = await page.locator("#zoom-value").textContent();
      await page
        .locator("#viewport")
        .dispatchEvent("wheel", { deltaY: -100, ctrlKey: true });
      assert.equal(await page.locator("#zoom-value").textContent(), zoomText);

      await page.locator("#actual-size").click();
      const panStart = { x: workspace.x + 300, y: workspace.y + 200 };
      const panRect = await values(page);
      for (const mode of ["space", "middle", "button"]) {
        await page.locator("#viewport").evaluate((node) => {
          node.scrollLeft = 200;
          node.scrollTop = 150;
        });
        if (mode === "button") await page.locator("#pan").click();
        await page.locator("#viewport").focus();
        await page.mouse.move(panStart.x, panStart.y);
        if (mode === "space") await page.keyboard.down("Space");
        const button = mode === "middle" ? "middle" : "left";
        await page.mouse.down({ button });
        await page.mouse.move(panStart.x - 80, panStart.y - 60, { steps: 4 });
        await page.mouse.up({ button });
        if (mode === "space") await page.keyboard.up("Space");
        assert.deepEqual(
          await page
            .locator("#viewport")
            .evaluate((node) => [node.scrollLeft, node.scrollTop]),
          [280, 210],
        );
        assert.deepEqual(await values(page), panRect);
        assert.equal(await page.locator("#zoom-value").textContent(), "100%");
        if (mode === "button") await page.locator("#pan").click();
      }
      await page.locator("#viewport").focus();
      await page.mouse.move(panStart.x, panStart.y);
      await page.keyboard.down("Space");
      await page.mouse.down();
      await page.mouse.move(panStart.x - 30, panStart.y - 20);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.keyboard.up("Space");
      assert.deepEqual(
        await page
          .locator("#viewport")
          .evaluate((node) => [node.scrollLeft, node.scrollTop]),
        [280, 210],
      );
      assert.deepEqual(await values(page), panRect);
      await page.locator("#template").press("End");
      await page.locator("#template").press("Space");
      assert((await page.locator("#template").inputValue()).endsWith(" "));
      assert.equal(
        await page
          .locator("#viewport")
          .evaluate((node) => node.classList.contains("pan-ready")),
        false,
      );
      await page.locator("#template").fill("{width}x{height}+{x}+{y}");

      // Zoomed edges extend offscreen; their handles must remain usable.
      await setValues(page, [300, 100, 400, 1500]);
      await page.locator("#viewport").evaluate((node) => {
        node.scrollLeft = 200;
        node.scrollTop = 300;
      });
      await page.waitForFunction(() => {
        const handle = document.querySelector(".west")?.getBoundingClientRect();
        const viewport = document.getElementById("viewport");
        if (!handle || !viewport) return false;
        const frame = viewport.getBoundingClientRect();
        return (
          Math.abs(
            handle.top +
              handle.height / 2 -
              (frame.top + viewport.clientTop + viewport.clientHeight / 2),
          ) < 1
        );
      });
      assert(await page.locator(".north").isHidden());
      assert(await page.locator(".south").isHidden());
      const west = await page.locator(".west").boundingBox();
      assert(west);
      await page.mouse.move(west.x + west.width / 2, west.y + west.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        west.x + west.width / 2 + 40,
        west.y + west.height / 2,
      );
      await page.mouse.up();
      assert.deepEqual(await values(page), [340, 100, 360, 1500]);
      await setValues(page, [100, 100, 2000, 200]);
      await page.locator("#viewport").evaluate((node) => {
        node.scrollLeft = 500;
        node.scrollTop = 0;
      });
      await page.waitForFunction(() => {
        const handle = document
          .querySelector(".north")
          ?.getBoundingClientRect();
        const viewport = document.getElementById("viewport");
        if (!handle || !viewport) return false;
        const frame = viewport.getBoundingClientRect();
        return (
          Math.abs(
            handle.left +
              handle.width / 2 -
              (frame.left + viewport.clientLeft + viewport.clientWidth / 2),
          ) < 1
        );
      });
      assert(await page.locator(".west").isHidden());
      assert(await page.locator(".east").isHidden());
      await page.locator("#fit").click();
      if (screenshots)
        await page.screenshot({
          path: `test-results/${name}-desktop.png`,
          fullPage: true,
        });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator("#file").setInputFiles({
        ...file,
        name: `${"非常に長いファイル名".repeat(12)}.png`,
      });
      await loaded(page);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
      await page.locator("#actual-size").tap();
      await page.locator("#fit").tap();
      await page.locator("#viewport").press("Enter");
      await deselect.tap();
      assert(await page.locator("#selection").isHidden());
      await create.tap();
      assert(await page.locator("#selection").isVisible());
      assert.deepEqual(await values(page), [160, 120, 320, 240]);
      assert(await page.locator("#x").isEnabled());
      // Touch hover must not make a disabled pan mode look enabled.
      const pan = page.locator("#pan");
      const panBackground = await pan.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      );
      await pan.tap();
      assert.equal(await pan.getAttribute("aria-pressed"), "true");
      assert.notEqual(
        await pan.evaluate((node) => getComputedStyle(node).backgroundColor),
        panBackground,
      );
      await pan.tap();
      assert.equal(await pan.getAttribute("aria-pressed"), "false");
      assert.equal(
        await page
          .locator("#viewport")
          .evaluate((node) => node.classList.contains("pan-ready")),
        false,
      );
      assert.equal(
        await pan.evaluate((node) => getComputedStyle(node).backgroundColor),
        panBackground,
      );
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const actions = await page.locator(".header-actions").boundingBox();
        const title = await page.locator("h1").boundingBox();
        assert(actions && title && actions.y + actions.height <= title.y);
        const icon = await page.locator("#copy svg").boundingBox();
        // Check the rendered SVG content: the outer svg box alone misses this bug.
        const drawing = await page.locator("#copy use").boundingBox();
        assert(icon && drawing && drawing.width > 0 && drawing.height > 0);
        assert(drawing.y >= icon.y - 1);
        assert(drawing.y + drawing.height <= icon.y + icon.height + 1);
      }
      if (screenshots)
        await page.screenshot({
          path: `test-results/${name}-mobile-dark.png`,
          fullPage: true,
        });
      await menuTrigger.tap();
      const menuBox = await menu.boundingBox();
      assert(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 390);
      if (screenshots)
        await page.screenshot({ path: `test-results/${name}-mobile-menu.png` });
      await page.locator("#about-trigger").tap();
      const mobilePinboardBox = await pinboard.boundingBox();
      const mobileContactBox = await contact.boundingBox();
      assert(
        mobilePinboardBox &&
          mobileContactBox &&
          mobilePinboardBox.x < mobileContactBox.x,
      );
      if (screenshots)
        await page.screenshot({
          path: `test-results/${name}-mobile-about.png`,
        });
      await page.touchscreen.tap(1, 1);
      assert(await about.isHidden());
      await helpTrigger.tap();
      const mobileHelpBox = await help.boundingBox();
      assert(
        mobileHelpBox &&
          mobileHelpBox.x >= 0 &&
          mobileHelpBox.x + mobileHelpBox.width <= 390,
      );
      if (screenshots)
        await page.screenshot({ path: `test-results/${name}-mobile-help.png` });
      await page.touchscreen.tap(1, 1);
      assert(await help.isHidden());

      if (name === "chromium" || name === "edge") {
        const session = await context.newCDPSession(page);
        await page.locator("#viewport").scrollIntoViewIfNeeded();
        const bounds = await page.locator("#move").boundingBox();
        assert(bounds);
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        const before = await values(page);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        });
        await session.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + 10, y: y + 10 }],
        });
        await session.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        const after = await values(page);
        assert((after[0] ?? 0) > (before[0] ?? 0));
        assert((after[1] ?? 0) > (before[1] ?? 0));

        await page.locator("#actual-size").tap();
        await page.locator("#pan").tap();
        await page.locator("#viewport").scrollIntoViewIfNeeded();
        await page.locator("#viewport").evaluate((node) => {
          node.scrollLeft = 100;
          node.scrollTop = 60;
        });
        const touchFrame = await page.locator("#viewport").boundingBox();
        assert(touchFrame);
        const touch = { x: touchFrame.x + 140, y: touchFrame.y + 100 };
        const beforePan = await values(page);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [touch],
        });
        await session.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: touch.x - 50, y: touch.y - 40 }],
        });
        await session.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        assert.deepEqual(
          await page
            .locator("#viewport")
            .evaluate((node) => [node.scrollLeft, node.scrollTop]),
          [150, 100],
        );
        assert.deepEqual(await values(page), beforePan);
        await page.locator("#pan").tap();
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      console.log(
        `PASS ${name}: image loading, selection, cancellation, keyboard, zoom, pan, visible handles, theme, menus, dialogs, clipboard, responsive layout`,
      );
    } catch (error) {
      failed = true;
      await failurePage
        ?.screenshot({
          path: `test-results/${name}-failure.png`,
          fullPage: true,
        })
        .catch(() => {});
      console.error(`FAIL ${name}`, error);
    } finally {
      await browser.close();
    }
  }

  const nested = await preview({
    base: "/nested/",
    preview: { host: "127.0.0.1", port: 0, open: false },
  });
  try {
    const nestedAddress = nested.httpServer.address();
    assert(nestedAddress && typeof nestedAddress !== "string");
    const browser = await chromium.launch(useEdge ? { channel: "msedge" } : {});
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${nestedAddress.port}/nested/`);
      await page.locator("#menu-trigger").click();
      await page.locator("#about-trigger").click();
      // External SVG references must render beneath a deployment subdirectory.
      await page.waitForFunction(() =>
        [...document.querySelectorAll<SVGUseElement>("svg use")]
          .filter((node) => node.ownerSVGElement?.getBoundingClientRect().width)
          .every((node) => node.getBBox().width > 0),
      );
      await page.keyboard.press("Escape");
      await page.locator("#file").setInputFiles(await imageFile(page, 1, 1));
      await loaded(page);
      assert(await page.locator("#selection").isHidden());
      await page.locator("#viewport").press("Enter");
      assert.equal(await page.locator("#output").inputValue(), "1x1+0+0");
      console.log("PASS subdirectory deployment");

      // CSS must size icons before the development entry script can run.
      const dev = await createServer({
        server: { host: "127.0.0.1", port: 0, open: false },
      });
      try {
        await dev.listen();
        const devAddress = dev.httpServer?.address();
        assert(devAddress && typeof devAddress !== "string");
        const initial = await browser.newPage({ javaScriptEnabled: false });
        await initial.goto(`http://127.0.0.1:${devAddress.port}`);
        for (const selector of ["#help-trigger svg", "#empty svg"]) {
          await initial.waitForFunction((selector) => {
            const use = document.querySelector<SVGUseElement>(
              `${selector} use`,
            );
            return use && use.getBBox().width > 0;
          }, selector);
          const box = await initial.locator(selector).boundingBox();
          assert(
            box &&
              box.width > 0 &&
              box.width <= 64 &&
              box.height > 0 &&
              box.height <= 64,
          );
        }
        await initial.close();
        console.log("PASS initial icon sizing without JavaScript");
      } finally {
        await dev.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve) =>
      nested.httpServer.close(() => resolve()),
    );
  }
} finally {
  await new Promise<void>((resolve) =>
    server.httpServer.close(() => resolve()),
  );
}
if (failed) process.exitCode = 1;
