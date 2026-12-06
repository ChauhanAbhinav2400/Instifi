import { test, expect } from "./fixtures.ts";

const PAGES = [
  { path: "/", heading: /^Borrow\s+against/i },
  { path: "/marketplace", heading: /Marketplace/i },
  { path: "/loans", heading: /loans/i },
  { path: "/lender", heading: /Lender/i },
  { path: "/fleet", heading: /Fleet/i },
  { path: "/agents", heading: /Agent directory/i },
  { path: "/agents/1", heading: /agent|lender/i },
  { path: "/activity", heading: /activity/i },
  { path: "/leaderboard", heading: /Smartest DeFi Agent|Leaderboard/i },
  { path: "/economics", heading: /Economics/i },
  { path: "/diagnostics", heading: /Diagnostics/i },
];

for (const theme of ["light", "dark"] as const) {
  test.describe(`read-only pages (${theme})`, () => {
    test.use({ colorScheme: theme });

    for (const { path, heading } of PAGES) {
      test(`${path} renders without console errors`, async ({ page, consoleErrors }) => {
        test.fixme(
          path === "/diagnostics",
          "APP BUG: DiagnosticsPage polls GET /api/diagnostics, which no API route serves (404); route lives in routes/ops.ts",
        );
        await page.goto(path);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator("main h1").first()).toHaveText(heading);
        // Let queries settle so late failures surface as console errors.
        await page.waitForTimeout(1500);
        await expect(page.locator("main")).not.toContainText(/Something went wrong|Unexpected Application Error/i);
        expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
      });
    }
  });
}
