const config = { testDir: ".", testMatch: "*.spec.mjs", timeout: 120_000, retries: 0, workers: 1, forbidOnly: true, reporter: [["list"]], use: { headless: true, screenshot: "only-on-failure" } };

export default config;
