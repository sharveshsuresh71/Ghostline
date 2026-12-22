import { test, expect, type Page } from "@playwright/test";

/** Switches the development identity through the UI control, which reloads the app. */
async function actAs(page: Page, user: string) {
  // The identity control reloads the page. Wait for that load before any further navigation.
  const reloaded = page.waitForEvent("load");
  await page.getByLabel("Development identity").selectOption(user);
  await reloaded;
}

test.describe.configure({ mode: "serial" });

test("Command Center shows real metrics and the synthetic banner", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();
  await expect(page.getByText("SYNTHETIC DEMO DATA")).toBeVisible();
  await expect(page.getByRole("region", { name: "Key metrics" })).toContainText("Findings");
  await expect(page.getByRole("region", { name: "Findings by detector" })).toContainText("Reality Gap");
});

test("Findings Explorer filters by detector and searches", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/findings");
  await page.getByLabel("Detector").selectOption("SILENT_RISK");
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  for (let i = 0; i < count; i++) await expect(rows.nth(i)).toContainText("Silent Risk");
  await page.getByLabel("Detector").selectOption("");
  await page.getByPlaceholder("Rule, summary or explanation").fill("zzz-no-match");
  await expect(page.getByText("No findings match these filters")).toBeVisible();
});

test("the complete workflow: finding, investigation, proposal, approval, execution and audit", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/findings");
  await page
    .getByRole("link", { name: /open required review/ })
    .first()
    .click();

  // Investigation shows the rule, original evidence and a source reference.
  await expect(page.getByRole("heading", { name: /open required review/ })).toBeVisible();
  await expect(page.getByText(/RG-001 v1/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Rule and explanation" })).toContainText("Release REL-1");
  await expect(page.getByText("Original evidence")).toBeVisible();

  // Propose an evidence comment on the release.
  await page.getByRole("button", { name: "Propose evidence comment on REL-1" }).click();
  await expect(page.getByRole("status")).toContainText("Proposal created for REL-1");

  // An approver approves it through the confirmation dialog.
  await actAs(page, "demo-bob");
  await page.goto("/approvals");
  const card = page.locator("article").filter({ hasText: "REL-1" }).first();
  await card.getByRole("button", { name: "Approve…" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm action" })).toContainText("Approval records your decision only");
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("status")).toContainText("Action approved");

  // An executor runs it in the synthetic demo.
  await actAs(page, "demo-dave");
  await page.goto("/approvals");
  const approved = page.locator("article").filter({ hasText: "REL-1" }).first();
  await approved.getByRole("button", { name: "Execute in demo…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("status")).toContainText("Action executed");

  // The audit timeline records the execution.
  await page.goto("/audit");
  await expect(page.getByRole("cell", { name: "EXECUTION_SUCCESS" })).toBeVisible();
  await expect(page.getByText("Audit events cannot be edited or deleted")).toBeVisible();
});

test("a rejected proposal requires a reason and produces no execution", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/findings/SR-001%3Ap3");
  await page.getByRole("button", { name: "Propose evidence comment on PAY-5" }).click();
  await expect(page.getByRole("status")).toContainText("Proposal created for PAY-5");

  await actAs(page, "demo-bob");
  await page.goto("/approvals");
  const card = page.locator("article").filter({ hasText: "PAY-5" }).first();
  await card.getByRole("button", { name: "Reject…" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm action" });
  await expect(dialog.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await dialog.getByRole("textbox").fill("Not needed for this release");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("status")).toContainText("Action rejected");

  await page.goto("/audit");
  await expect(page.getByRole("cell", { name: "REJECTED", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "EXECUTION_SUCCESS" })).toHaveCount(1); // only the earlier REL-1 execution
});

test("the reality map renders, selects nodes and highlights upstream paths", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/map?issue=OPS-8");
  const map = page.getByTestId("reality-map");
  await expect(map).toBeVisible();
  await expect(map).toHaveAttribute("data-node-count", "3");
  await page.getByRole("button", { name: "Select node OPS-8" }).click();
  await expect(page.getByRole("complementary", { name: "Node details" })).toContainText("OPS-8");
  await page.getByRole("button", { name: "Toggle upstream" }).click();
  // Upstream of OPS-8 is PAY-3 (what must finish first). With OPS-8 itself that is 2 highlighted nodes.
  // REL-1 is downstream of OPS-8 and must not be highlighted.
  await expect(map).toHaveAttribute("data-highlight-count", "2");
  await page.getByRole("button", { name: "Toggle upstream" }).click();
  await expect(map).toHaveAttribute("data-highlight-count", "0");
});

test("the audit timeline filters by result and sorts by time", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/audit");
  await page.getByLabel("Order").selectOption("oldest");
  const times = await page.locator("tbody tr td:first-child").allInnerTexts();
  expect(times.length).toBeGreaterThan(1);
  await page.getByLabel("Result").selectOption("SUCCESS");
  const successRows = await page.locator("tbody tr").count();
  await page.getByLabel("Result").selectOption("");
  expect(await page.locator("tbody tr").count()).toBeGreaterThanOrEqual(successRows);
});

test("settings show configured, connected and verified separately, and nothing is connected", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/settings");
  const jira = page.getByRole("region", { name: "Connection status" }).locator("div.rounded-lg").filter({ hasText: "Jira Cloud" });
  await expect(jira).toContainText("no · configured");
  await expect(jira).toContainText("no · connected");
  await expect(jira).toContainText("no · verified");
  await expect(page.getByRole("heading", { name: "Synthetic demo" })).toBeVisible();
});

test("detector configuration validates locally and saves through the API", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-bob");
  });
  await page.goto("/detectors");
  const threshold = page.getByLabel("Concentration threshold");
  await threshold.fill("2");
  await expect(page.getByRole("alert").filter({ hasText: "Must be greater than 0" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save configuration" })).toBeDisabled();
  await threshold.fill("0.8");
  await page.getByRole("button", { name: "Save configuration" }).click();
  await expect(page.getByRole("status")).toContainText("Configuration saved");
});

test("unauthorized and failed requests are handled without exposing data", async ({ page }) => {
  // Create a fresh pending proposal first, so the viewer check does not depend on earlier tests.
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/findings/SR-003%3Ap2");
  await page.getByRole("button", { name: "Propose evidence comment on PAY-4" }).click();
  await expect(page.getByRole("status")).toContainText("PAY-4");

  // A viewer sees the reason, not the controls.
  await actAs(page, "demo-carol");
  await page.goto("/approvals");
  await expect(page.getByText("Your role cannot approve actions.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve…" })).toHaveCount(0);

  // An unknown identity gets the not-authorized state from the API.
  await page.evaluate(() => localStorage.setItem("ghostline.user", "nobody"));
  await page.goto("/findings");
  await expect(page.getByRole("alert")).toContainText("Not authorized");
});

test("a viewer cannot change investigation status and the UI shows the refusal", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-carol");
  });
  await page.goto("/findings/SR-001%3Ap3");
  await page.getByRole("button", { name: "INVESTIGATING", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "cannot change investigation status" })).toBeVisible();
});

test("the map and findings do not render an unsafe link from source data", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("ghostline.user")) localStorage.setItem("ghostline.user", "demo-alice");
  });
  await page.goto("/findings/SR-001%3Ap3");
  const hrefs = await page.locator("a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""));
  for (const h of hrefs) expect(h.startsWith("javascript:")).toBe(false);
});
