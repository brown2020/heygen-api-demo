/* global process, URL */
// Signed-in UI gate on the deployed Vercel preview (real Firebase, real login
// form, real src/proxy.ts). Never skips: missing E2E_* secrets fail the test.
// Secret values are never logged or used in assertion messages.
// Never clicks "Fetch Talking Photos", "Generate Video" or opens checkout, so no
// HeyGen credits or Stripe objects are spent.
import { test, expect } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cfg = JSON.parse(readFileSync(new URL("./signed-in.config.json", import.meta.url), "utf8"));
const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
const resultsDir = process.env.SMOKE_RESULTS_DIR || fileURLToPath(new URL("./results/", import.meta.url));
const SESSION_COOKIE = "firebase-id-token";

function requireEnv() {
  const missing = ["E2E_EMAIL", "E2E_PASSWORD"].filter((k) => !process.env[k]?.trim());
  expect(missing, "required E2E secrets are missing (set them as repo secrets)").toEqual([]);
  expect(base, "PREVIEW_URL is not set").not.toBe("");
  expect(cfg.protectedRoutes?.length ?? 0, "signed-in.config.json lists no protected routes").toBeGreaterThan(0);
}

// Same-origin 5xx from pages, server actions or API routes fails the test.
function watchServerErrors(page) {
  const errors = [];
  page.on("response", (res) => {
    if (res.status() >= 500 && res.url().startsWith(base)) {
      errors.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`);
    }
  });
  return errors;
}

// Each check is one distinct behaviour; the list is written only when the whole test passes.
function recorder(name) {
  const passed = [];
  return {
    async check(label, fn) {
      await test.step(label, fn);
      passed.push(label);
    },
    save() {
      mkdirSync(resultsDir, { recursive: true });
      writeFileSync(`${resultsDir}/${name}.json`, JSON.stringify(passed));
    },
  };
}

test("signed-out visitors are blocked from protected pages", async ({ page, context }) => {
  requireEnv();
  const r = recorder("signed-out");
  const errors = watchServerErrors(page);

  await r.check("signed-out home shows the sign-in form and no account menu", async () => {
    const res = await page.goto(base + cfg.loginPath);
    expect(res?.status()).toBe(200);
    await expect(page.locator('form input[type="email"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('header button[aria-haspopup="menu"]')).toHaveCount(0);
    await expect(page.getByText("User ID", { exact: true })).toHaveCount(0);
  });

  for (const route of cfg.protectedRoutes) {
    await r.check(`signed-out GET ${route} is denied (401)`, async () => {
      const res = await page.goto(base + route);
      expect(res?.status(), `${route} status`).toBe(401);
      await expect(page.locator("body")).toHaveText("Unauthorized");
    });
  }

  await r.check("forged session cookie is rejected on /profile (401)", async () => {
    await context.addCookies([{ name: SESSION_COOKIE, value: "forged.e30.invalid", url: base }]);
    const res = await page.goto(base + "/profile");
    expect(res?.status()).toBe(401);
    await expect(page.getByText("User Profile", { exact: true })).toHaveCount(0);
    await context.clearCookies();
  });

  expect(errors, "5xx responses from the preview").toEqual([]);
  r.save();
});

test("signs in through the UI and reaches signed-in-only pages", async ({ page, context }) => {
  requireEnv();
  const email = process.env.E2E_EMAIL.trim().toLowerCase();
  const r = recorder("signed-in");
  const errors = watchServerErrors(page);
  const accountMenu = page.locator('header button[aria-haspopup="menu"]');
  const sessionCookie = async () => (await context.cookies(base)).find((c) => c.name === SESSION_COOKIE);

  await r.check("signs in through the login form and gets an httpOnly server session", async () => {
    await page.goto(base + cfg.loginPath);
    await page.locator('form input[type="email"]').fill(process.env.E2E_EMAIL.trim());
    await page.locator('form input[type="password"]').fill(process.env.E2E_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await expect(accountMenu).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("User ID", { exact: true })).toBeVisible();
    await expect(page.locator('form input[type="password"]')).toHaveCount(0);
    await expect(page.getByText(/Could not start a server session/)).toHaveCount(0);
    await expect
      .poll(async () => (await sessionCookie())?.httpOnly === true, { message: "httpOnly session cookie", timeout: 15_000 })
      .toBe(true);
  });

  await r.check("/profile renders the signed-in user's profile on a fresh load (200)", async () => {
    const res = await page.goto(base + "/profile");
    expect(res?.status()).toBe(200);
    await expect(page.getByText("User Profile", { exact: true })).toBeVisible();
    await expect(page.getByText(/Conversation Credits:/)).toBeVisible();
    const loginEmail = page.getByText("Login email", { exact: true }).locator("xpath=following-sibling::div");
    await expect
      .poll(async () => (await loginEmail.textContent())?.trim().toLowerCase() === email, {
        message: "profile shows the E2E account email",
        timeout: 20_000,
      })
      .toBe(true);
  });

  await r.check("/avatars renders the talking-photo gallery from Firestore (200)", async () => {
    const res = await page.goto(base + "/avatars");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("button", { name: "Fetch Talking Photos" })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("main ul li").first().or(page.getByText(/No talking photos available/))).toBeVisible();
    await expect(page.getByText("Could not load talking photos.")).toHaveCount(0);
  });

  await r.check("/generate loads and its requireUser server action succeeds (200)", async () => {
    // listTalkingPhotoVideos posts the talking photo id; establishAuthSession posts a JWT ("eyJ...").
    const listCall = page
      .waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          Boolean(res.request().headers()["next-action"]) &&
          !/^\["eyJ/.test(res.request().postData() || ""),
        { timeout: 30_000 },
      )
      .catch(() => null);
    const res = await page.goto(base + "/generate");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Generate", exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Sign in before generating|Firebase is not configured/)).toHaveCount(0);
    const previous = page.getByRole("heading", { name: "Previous Videos" });
    const pickFirst = page.getByRole("link", { name: "Go to Avatars" });
    await expect(previous.or(pickFirst)).toBeVisible({ timeout: 20_000 });
    if (await previous.isVisible()) {
      const listed = await listCall;
      expect(listed?.status(), "listTalkingPhotoVideos server action status").toBe(200);
      await expect(page.getByText("Could not load previous videos.")).toHaveCount(0);
    }
  });

  await r.check("signing out clears the server session and /profile is denied again (401)", async () => {
    await accountMenu.click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => Boolean(await sessionCookie()), { message: "session cookie cleared" }).toBe(false);
    const res = await page.goto(base + "/profile");
    expect(res?.status()).toBe(401);
  });

  expect(errors, "5xx responses from the preview").toEqual([]);
  r.save();
});
