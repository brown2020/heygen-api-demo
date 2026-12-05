/* global process, URL, indexedDB, localStorage, sessionStorage */
// Signed-in UI check on the deployed Vercel preview (real Firebase, real
// login form). Pre-main gate for apps with no signed-in server routes.
// Never skips: missing E2E_* secrets fail the test. Secrets are never logged.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync(new URL("./signed-in.config.json", import.meta.url), "utf8"));
const base = (process.env.PREVIEW_URL || "").replace(/\/$/, "");
const required = ["E2E_EMAIL", "E2E_PASSWORD", ...(cfg.requires || [])];

// True when the Firebase JS SDK has a persisted signed-in user (IndexedDB or localStorage).
async function firebaseUser(page) {
  return page.evaluate(() => new Promise((resolve) => {
    for (const store of [localStorage, sessionStorage])
      for (let i = 0; i < store.length; i++) if (store.key(i)?.startsWith("firebase:authUser:")) return resolve(true);
    const req = indexedDB.open("firebaseLocalStorageDb");
    req.onerror = () => resolve(false);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("firebaseLocalStorage")) return resolve(false);
      const all = db.transaction("firebaseLocalStorage", "readonly").objectStore("firebaseLocalStorage").getAll();
      all.onsuccess = () => resolve(all.result.some((x) => String(x?.fbase_key || "").startsWith("firebase:authUser:")));
      all.onerror = () => resolve(false);
    };
  })).catch(() => false); // navigation in progress: poll again
}

test("signs in through the UI and stays signed in after a reload", async ({ page }) => {
  const missing = required.filter((k) => !process.env[k]?.trim());
  expect(missing, "required E2E secrets are missing (set them as repo secrets)").toEqual([]);
  expect(base, "PREVIEW_URL is not set").not.toBe("");

  await page.goto(base + (cfg.loginPath || "/login"));
  if (cfg.gate) {
    // Site password gate in front of the app (E2E_SITE_PASSWORD).
    await page.locator(cfg.gate.passwordSelector || 'input[type="password"]').first().fill(process.env.E2E_SITE_PASSWORD);
    await page.locator(cfg.gate.submitSelector || 'button[type="submit"]').first().click();
    await page.waitForLoadState("networkidle");
    if (cfg.gate.thenGoto) await page.goto(base + cfg.gate.thenGoto);
  }
  for (const sel of cfg.preClicks || []) await page.locator(sel).first().click();
  await page.locator(cfg.emailSelector || 'input[type="email"]').first().fill(process.env.E2E_EMAIL);
  await page.locator(cfg.passwordSelector || 'input[type="password"]').first().fill(process.env.E2E_PASSWORD);
  await page.locator(cfg.submitSelector || 'button[type="submit"]').first().click();
  await expect.poll(() => firebaseUser(page), { timeout: 30_000, message: "Firebase user after sign-in" }).toBe(true);

  await page.reload();
  await expect.poll(() => firebaseUser(page), { timeout: 30_000, message: "Firebase user after reload" }).toBe(true);
  if (cfg.signedInSelector) await expect(page.locator(cfg.signedInSelector).first()).toBeVisible({ timeout: 20_000 });
  if (cfg.signedInText) await expect(page.getByText(new RegExp(cfg.signedInText, "i")).first()).toBeVisible({ timeout: 20_000 });
});
