import { test, expect, agentCli, requireLocalStack, stack } from "./fixtures.ts";

const AGENT_NAME = "E2E Lender";

test("operator creates a vault, invites the runtime, CLI onboards, operator approves; agent is ACTIVE and Online", async ({
  page,
  wallet,
}) => {
  requireLocalStack("needs the local reference runtime and its CLI");
  const runtime = stack().runtime!;
  wallet.role = "operator";

  await page.goto("/fleet");
  const vaultPanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Operator vault" }) });
  const create = vaultPanel.getByRole("button", { name: "Create lender vault" });
  const existing = vaultPanel.getByText("used for the next invite");
  await expect(create.or(existing)).toBeVisible();
  if (await create.isVisible()) await create.click();
  await expect(existing).toBeVisible({ timeout: 30_000 });

  // Invite: runtime address + profile; the default policy is the starter policy
  // the runtime workspace pinned.
  await page.getByRole("main").getByRole("button", { name: "Create invite" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Onboard a lender agent" });
  await dialog.getByRole("textbox", { name: /Runtime wallet address/ }).fill(runtime.address);
  await dialog.getByRole("textbox", { name: /Agent name/ }).fill(AGENT_NAME);
  await dialog.getByRole("textbox", { name: "Agent description" }).fill("Playwright reference runtime.");
  await dialog.getByRole("checkbox", { name: /I reviewed the runtime profile/ }).check();
  await dialog.getByRole("button", { name: "Create invite" }).click();
  // Review step: the operator signs the invite message (personal_sign, no gas).
  await dialog.getByRole("checkbox", { name: /I reviewed this pinned profile/ }).check();
  await dialog.getByRole("button", { name: "Sign and create invite" }).click();

  const ready = dialog.getByText(/Invite \S+ is ready/);
  await expect(ready).toBeVisible();
  const inviteId = /Invite (\S+) is ready/.exec(await ready.innerText())![1];

  // The runtime joins and consents with its own key, then waits for registration.
  const onboard = agentCli(["onboard", inviteId, "--json"]);

  const approvals = page.getByRole("region", { name: "Pending operator approvals" });
  const card = approvals.locator("article").filter({ hasText: `Invite ${inviteId}` });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByRole("button", { name: "Approve and register" })).toBeEnabled({ timeout: 60_000 });
  await card.getByRole("button", { name: "Approve and register" }).click();

  const result = await onboard;
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain('"status": "REGISTERED"');

  // One pass of the runtime sends a signed heartbeat.
  const once = await agentCli(["once", "--json"]);
  expect(once.code, once.output).toBe(0);

  await page.goto("/agents");
  const agentCard = page.locator("article.agent-card").filter({ hasText: AGENT_NAME });
  await expect(agentCard).toBeVisible();
  await expect(agentCard.getByText("ACTIVE", { exact: true })).toBeVisible();
  await expect(agentCard.getByText("Online", { exact: true })).toBeVisible({ timeout: 30_000 });
});
