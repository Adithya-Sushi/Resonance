import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
async function login(page: Page, admin = false) {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByLabel("Email", { exact: true })
    .fill(admin ? "admin@resonance.local" : "listener@resonance.local");
  await page.getByLabel("Password", { exact: true }).fill("ResonanceDemo!2026");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
test("registration and email password reset work through the sign-in dialog", async ({
  page,
}) => {
  const email = `recovery-${randomUUID().slice(0, 8)}@example.test`;
  const password = "SummerHills!2031";
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "New here? Create an account" })
    .click();
  await dialog.getByLabel("Display name").fill("Recovery test");
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill("weak");
  await dialog.getByRole("button", { name: "Create account" }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "Use 12–128 characters",
  );
  await dialog.getByLabel("Password", { exact: true }).fill(password);
  await dialog.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await dialog.getByRole("button", { name: "Forgot password?" }).click();
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await dialog.getByRole("button", { name: "Send reset code" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Reset your password" }),
  ).toBeVisible();

  const mailbox = process.env.RESONANCE_E2E_MAILBOX!;
  let code: string | undefined;
  await expect
    .poll(async () => {
      const names = await readdir(mailbox).catch(() => []);
      for (const name of names) {
        const message = await readFile(path.join(mailbox, name), "utf8");
        if (message.includes("To: " + email))
          code = message.match(/Your code is ([0-9]{6})/)?.[1] ?? code;
      }
      return code ?? "";
    })
    .toMatch(/^\d{6}$/);
  await dialog.getByLabel("Reset code").fill(code!);
  const newPassword = "NorthernLake!2036";
  await dialog.getByLabel("New password", { exact: true }).fill(newPassword);
  await dialog.getByRole("button", { name: "Reset password" }).click();
  await expect(dialog.getByRole("status")).toContainText("Password updated");
  await dialog.getByLabel("Password", { exact: true }).fill(newPassword);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});
test("discovery and login meet automated WCAG checks and modal keyboard behavior", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Find your frequency." }),
  ).toBeVisible();
  let audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    audit.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => ({
        target: n.target,
        reason: n.failureSummary,
      })),
    })),
  ).toEqual([]);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Close", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  expect(
    await page
      .getByRole("dialog")
      .evaluate((el) => el.contains(document.activeElement)),
  ).toBe(true);
  audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    audit.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => ({
        target: n.target,
        reason: n.failureSummary,
      })),
    })),
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeFocused();
});
test("discovery and prefix search work without horizontal overflow", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Find your frequency." }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await page.getByLabel("Search catalog").fill("disfigure");
  await expect(
    page.locator("strong").filter({ hasText: "Blank" }),
  ).toBeVisible();
  await expect(
    page.locator("strong").filter({ hasText: "Heroes Tonight" }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
test("listener creates playlist, adds repeated song and sees saved history", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("link", { name: "Your library", exact: true }).click();
  const name = "Browser test " + Date.now();
  await page.getByLabel("New playlist name").fill(name);
  await page
    .getByRole("button", { name: "Create playlist", exact: true })
    .click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await page.getByLabel("Search catalog").fill("faded");
  for (let i = 0; i < 2; i++) {
    await page
      .getByRole("button", { name: "Add Faded to playlist", exact: true })
      .click();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Add to playlist", exact: true }),
    ).toHaveCount(0);
  }
  await page.getByRole("link", { name: "Your library", exact: true }).click();
  await page
    .getByRole("link")
    .filter({ has: page.getByRole("heading", { name, exact: true }) })
    .click();
  await expect(
    page.locator("strong").filter({ hasText: /^Faded$/ }),
  ).toHaveCount(2);
  await page
    .getByRole("link", { name: "Recently played", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Recently played", exact: true }),
  ).toBeVisible();
});
test("genre discovery reaches songs beyond the initial catalog page", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "House", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Play Moonlight", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play Blank", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await page
    .getByLabel("Genre", { exact: true })
    .selectOption({ label: "Electronic Rock" });
  await expect(
    page.getByRole("button", { name: "Play Severed Rose", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play Faded", exact: true }),
  ).toHaveCount(0);
});
test("admin Catalog browses every active song and resets pagination when changing type", async ({
  page,
}) => {
  await login(page, true);
  const expected = [];
  for (let i = 1; ; i++) {
    const response = await page.request.get(`/api/v1/songs?limit=50&page=${i}`);
    expect(response.ok()).toBe(true);
    const result = await response.json();
    expected.push(...result.items);
    if (expected.length >= result.total) break;
  }
  expect(expected).toHaveLength(70);
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/songs") requests.push(url);
  });
  await page.getByRole("link", { name: "Admin studio", exact: true }).click();
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  const records = page.getByRole("region", { name: "Catalog records" });
  const pages = page.getByRole("navigation", { name: "Song catalog pages" });
  await expect(pages.getByRole("button", { name: "Previous" })).toBeDisabled();
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    const batch = expected.slice(i * 24, (i + 1) * 24);
    await expect(pages).toContainText(
      `${i * 24 + 1}–${i * 24 + batch.length} of 70 active songs`,
    );
    await expect(records.locator("strong")).toHaveText(
      batch.map((s) => s.title),
    );
    await expect(records.locator("small")).toHaveText(
      batch.map(() => "active"),
    );
    seen.push(...(await records.locator("strong").allTextContents()));
    if (i < 2) await pages.getByRole("button", { name: "Next" }).click();
  }
  expect(seen).toEqual(expected.map((s) => s.title));
  await expect(pages.getByRole("button", { name: "Next" })).toBeDisabled();
  await pages.getByRole("button", { name: "Previous" }).click();
  await expect(pages).toContainText("25–48 of 70 active songs");
  await page.getByLabel("Catalog type").selectOption("artists");
  await expect(pages).toHaveCount(0);
  await page.getByLabel("Catalog type").selectOption("songs");
  await expect(pages).toContainText("1–24 of 70 active songs");
  expect(requests.length).toBeGreaterThanOrEqual(3);
  expect(requests.every((url) => !url.searchParams.has("includeRetired"))).toBe(
    true,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("admin Catalog returns to a valid page after retiring its last song", async ({
  page,
}) => {
  await login(page, true);
  const response = await page.request.get("/api/v1/songs?limit=25");
  const { items } = await response.json();
  const last = items[24];
  await page.route("**/api/v1/songs?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const pageNumber = Number(params.get("page") || 1);
    const limit = Number(params.get("limit") || 24);
    await route.fulfill({
      json: {
        items: items.slice((pageNumber - 1) * limit, pageNumber * limit),
        total: items.length,
        page: pageNumber,
        limit,
      },
    });
  });
  await page.route(`**/api/v1/admin/songs/${last.songId}`, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    items.pop();
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("link", { name: "Admin studio", exact: true }).click();
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  const pages = page.getByRole("navigation", { name: "Song catalog pages" });
  await pages.getByRole("button", { name: "Next" }).click();
  await expect(pages).toContainText("25–25 of 25 active songs");
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: `Retire ${last.title}`, exact: true })
    .click();
  await expect(pages).toContainText("1–24 of 24 active songs");
  await expect(
    page.getByRole("region", { name: "Catalog records" }).locator("strong"),
  ).toHaveCount(24);
  await expect(
    page.getByRole("button", { name: `Retire ${last.title}`, exact: true }),
  ).toHaveCount(0);
  await expect(pages.getByRole("button", { name: "Next" })).toBeDisabled();
  await expect(pages.getByRole("button", { name: "Previous" })).toBeDisabled();
});

test("admin import clearly explains missing API configuration", async ({
  page,
}) => {
  await login(page, true);
  await page.getByRole("link", { name: "Admin studio", exact: true }).click();
  await page.getByRole("link", { name: "Import music", exact: true }).click();
  await page.getByLabel("YouTube links").fill("https://youtu.be/dQw4w9WgXcQ");
  await page
    .getByRole("button", { name: "Prepare import", exact: true })
    .click();
  await expect(
    page.getByText("Configure YOUTUBE_API_KEY in .env to import from YouTube", {
      exact: true,
    }),
  ).toBeVisible();
});
test("controlled player starts, remains mounted across routes, and checkpoints", async ({
  page,
}) => {
  await page.route("https://www.youtube.com/iframe_api", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.YT={Player:class{constructor(id,options){this.state=2;this.t=0;this.o=options;this.el=document.getElementById(id);this.el.setAttribute('data-test-player','ready');setTimeout(()=>options.events.onReady(),10);setInterval(()=>{if(this.state===1)this.t+=.25},250)}setVolume(){}getCurrentTime(){return this.t}getPlayerState(){return this.state}getPlaybackRate(){return 1}setPlaybackRate(){}loadVideoById(){this.t=0;this.playVideo()}playVideo(){this.state=1;this.o.events.onStateChange({data:1})}pauseVideo(){this.state=2;this.o.events.onStateChange({data:2})}}};window.onYouTubeIframeAPIReady();`,
    }),
  );
  await login(page);
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await page.getByLabel("Search catalog").fill("Faded");
  await page
    .getByRole("button", { name: "Play Faded", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Your library", exact: true }).click();
  await expect(page.locator('[data-test-player="ready"]')).toHaveCount(1);
  await expect(page.locator(".video-frame")).toBeInViewport({ ratio: 1 });
  const response = page.waitForResponse(
    (r) => r.url().includes("/playback/") && r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  expect((await response).status()).toBe(200);
});
test("retired songs leave the player queue and cached catalog, including during playback", async ({
  page,
}) => {
  await page.route("https://www.youtube.com/iframe_api", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.YT={Player:class{constructor(id,o){this.state=2;this.t=0;this.o=o;setTimeout(()=>o.events.onReady(),10);setInterval(()=>{if(this.state===1)this.t+=.25},250)}setVolume(){}getCurrentTime(){return this.t}getPlayerState(){return this.state}getPlaybackRate(){return 1}setPlaybackRate(){}loadVideoById(){this.t=0;this.playVideo()}playVideo(){this.state=1;this.o.events.onStateChange({data:1})}pauseVideo(){this.state=2;this.o.events.onStateChange({data:2})}}};window.onYouTubeIframeAPIReady();`,
    }),
  );
  await login(page);
  const response = await page.request.get("/api/v1/songs?limit=24");
  const { items } = await response.json();
  const ids = new Set<string>(items.map((s: any) => s.songId));
  await page.route("**/api/v1/songs/availability", (route) =>
    route.fulfill({ json: { songIds: [...ids] } }),
  );
  await page.route(/\/api\/v1\/songs\?/, async (route) => {
    const songs = items.filter((s: any) => ids.has(s.songId));
    const params = new URL(route.request().url()).searchParams;
    const limit = Number(params.get("limit") || 24);
    const currentPage = Number(params.get("page") || 1);
    await route.fulfill({
      json: {
        items: songs.slice((currentPage - 1) * limit, currentPage * limit),
        total: songs.length,
        page: currentPage,
        limit,
      },
    });
  });
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await page
    .getByRole("button", { name: `Play ${items[0].title}`, exact: true })
    .click();
  await expect(page.locator(".track-caption h3")).toHaveText(items[0].title);
  await expect(page.locator(".queue-list .queue-item")).toHaveCount(8);
  // A stale song row must be checked again before it can become Now playing.
  ids.delete(items[2].songId);
  await page
    .getByRole("button", { name: `Play ${items[2].title}`, exact: true })
    .click();
  await expect(
    page
      .locator(".queue-list strong")
      .filter({
        hasText: new RegExp(
          `^${items[2].title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        ),
      }),
  ).toHaveCount(0);
  await expect(page.locator(".track-caption h3")).toHaveText(items[0].title);
  await expect(
    page.getByRole("button", { name: `Play ${items[2].title}`, exact: true }),
  ).toHaveCount(0);
  // Polling also removes a retired current track without another Play click.
  ids.delete(items[0].songId);
  await expect(page.locator(".track-caption h3")).toHaveText(items[1].title, {
    timeout: 15000,
  });
  await expect(
    page.getByRole("button", { name: `Play ${items[0].title}`, exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .locator(".player-bar")
      .getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
});

test("blocked YouTube videos explain the failure beside the controls and another track can play", async ({
  page,
}) => {
  await page.route("https://www.youtube.com/iframe_api", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.YT={Player:class{constructor(id,o){this.o=o;this.state=2;setTimeout(()=>o.events.onReady(),10)}setVolume(){}getCurrentTime(){return 0}getPlayerState(){return this.state}getPlaybackRate(){return 1}setPlaybackRate(){}loadVideoById(id){if(id==='p7ZsBPK656s'){this.state=-1;this.o.events.onError({data:150})}else this.playVideo()}playVideo(){this.state=1;this.o.events.onStateChange({data:1})}pauseVideo(){this.state=2;this.o.events.onStateChange({data:2})}}};window.onYouTubeIframeAPIReady();`,
    }),
  );
  await login(page);
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await page.getByLabel("Search catalog").fill("Blank");
  await page
    .getByRole("button", { name: "Play Blank", exact: true })
    .first()
    .click();
  const bar = page.locator(".player-bar");
  await expect(bar.getByRole("alert")).toContainText(
    "owner does not allow playback",
  );
  await expect(bar.getByRole("alert")).toBeInViewport({ ratio: 1 });
  await expect(
    bar.getByRole("button", { name: "Video unavailable", exact: true }),
  ).toBeDisabled();
  await expect(
    bar.getByRole("link", { name: "Watch on YouTube" }),
  ).toHaveAttribute("href", "https://www.youtube.com/watch?v=p7ZsBPK656s");
  await page.getByLabel("Search catalog").fill("Faded");
  await page
    .getByRole("button", { name: "Play Faded", exact: true })
    .first()
    .click();
  await expect(bar.getByRole("alert")).toHaveCount(0);
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeEnabled();
  await bar.getByRole("button", { name: "Pause", exact: true }).click();
  await bar.getByRole("button", { name: "Play", exact: true }).click();
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeEnabled();
});
