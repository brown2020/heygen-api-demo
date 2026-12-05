export default { testDir: ".", testMatch: "*.spec.mjs", timeout: 120_000, retries: 0, reporter: [["list"]], use: { headless: true, screenshot: "only-on-failure" } };
