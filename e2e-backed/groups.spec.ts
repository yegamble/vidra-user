import { expect, test, type Page } from "@playwright/test";

import {
  addGroupMemberStatus,
  conversationMessages,
  conversationStatus,
  groupInboxFor,
  messagesStatus,
  registerUser,
  startGroup,
  uniqueId,
} from "./fixtures";

// Group conversations against a real vidra-core + PostgreSQL. The browser makes
// each change; every claim about what the OTHER members hold is then read back
// through the API with that member's own token, so a row echoed to the person
// who made the change is never mistaken for one that reached everybody.

const PASSWORD = "supersecret-e2e";

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Open account menu" })).toBeVisible();
}

// The inbox row of a group is a link named by the group's title. Client-side
// navigation from the header keeps the in-memory session.
async function openGroupFromInbox(page: Page, title: string, groupId: string) {
  await page.getByRole("link", { name: "Messages" }).first().click();
  await page.getByRole("link", { name: title }).click();
  // A row with unread messages carries `?unread=N`; one without carries nothing.
  await expect(page).toHaveURL(new RegExp(`/messages/${groupId}(\\?|$)`));
}

const memberIds = (row: { members?: Array<{ user_id: string }> }) => (row.members ?? []).map((m) => m.user_id).sort();

// A starts a group from New message by naming two people; the first message
// reaches B's and C's inboxes as ONE group row each. Naming the same people
// again makes a second conversation rather than reopening the first.
test("a group started from New message reaches every member, and the same people can start another", async ({
  page,
  request,
}) => {
  const a = await registerUser(request, "ann");
  const b = await registerUser(request, "ben");
  const c = await registerUser(request, "cat");
  const title = `Crew ${uniqueId()}`;
  const firstMessage = `group-hello-${uniqueId()}`;

  // --- A signs in through the UI and opens New message from the inbox.
  await login(page, a.email);
  await page.getByRole("link", { name: "Messages" }).first().click();
  await page.getByRole("button", { name: "New message" }).click();
  const dialog = page.getByRole("dialog", { name: "New message" });

  // Each whole username + Add becomes a chip; the second person makes it a group.
  for (const member of [b, c]) {
    await dialog.getByLabel("Username", { exact: true }).fill(member.username);
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog.getByRole("button", { name: `Remove @${member.username}`, exact: true })).toBeVisible();
  }
  await dialog.getByLabel("Group name (optional)").fill(title);
  await dialog.getByLabel("Message", { exact: true }).fill(firstMessage);

  // Send → one POST makes the group, a second writes in it, then the thread opens.
  const created = page.waitForResponse(
    (r) => /\/api\/v1\/conversations$/.test(r.url()) && r.request().method() === "POST",
  );
  const sent = page.waitForResponse(
    (r) => /\/api\/v1\/conversations\/[^/]+\/messages$/.test(r.url()) && r.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  expect((await created).status()).toBe(201);
  expect((await sent).status()).toBe(201);

  // Landed in the group's thread: its name, its size, and the message. Scope the
  // message to the thread's role=log — the conversation rail beside it can show
  // the same text as the row's preview.
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]+$/);
  const groupId = page.url().split("/messages/")[1];
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByText("3 members", { exact: true })).toBeVisible();
  await expect(page.getByRole("log").getByText(firstMessage)).toBeVisible();

  // --- Persisted for the OTHERS: B's and C's own inboxes (API reads with their
  // tokens) each hold exactly one row for it — a group of the three, owned by A,
  // with A's message as the one unread.
  for (const member of [b, c]) {
    const rows = (await groupInboxFor(request, member.token)).filter((row) => row.id === groupId);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("group");
    expect(rows[0].title).toBe(title);
    expect(rows[0].owner_id).toBe(a.id);
    expect(memberIds(rows[0])).toEqual([a.id, b.id, c.id].sort());
    expect(rows[0].last_message_body).toBe(firstMessage);
    expect(rows[0].unread_count).toBe(1);
  }

  // --- The same people, even under the same name, are a NEW conversation (made
  // here through the API as A): a different id, and A's inbox now lists both.
  const second = await startGroup(request, a.token, [b.id, c.id], title);
  expect(second.kind).toBe("group");
  expect(second.id).not.toBe(groupId);
  const mine = (await groupInboxFor(request, a.token)).filter((row) => row.kind === "group");
  expect(mine.map((row) => row.id).sort()).toEqual([groupId, second.id].sort());
});

// A member who is not the owner adds someone from the group's info panel, after
// being told that person will see what was written before; the newcomer can
// then read it. A member who leaves is out of every read, and cannot be put back.
test("a member adds someone who can read what came before; someone who leaves is out for good", async ({
  page,
  browser,
  request,
}) => {
  // Three people sign in through the UI, one after another.
  test.setTimeout(90_000);

  const a = await registerUser(request, "ann");
  const b = await registerUser(request, "ben");
  const c = await registerUser(request, "cat");
  const d = await registerUser(request, "dee");
  const title = `Crew ${uniqueId()}`;
  const firstMessage = `before-you-joined-${uniqueId()}`;

  // Seeded through the API: A makes the group with B and C and writes in it.
  const { id: groupId } = await startGroup(request, a.token, [b.id, c.id], title, firstMessage);

  // --- B signs in and opens the group from the inbox.
  await login(page, b.email);
  await openGroupFromInbox(page, title, groupId);
  await expect(page.getByRole("log").getByText(firstMessage)).toBeVisible();

  // --- B adds D from Group info. Naming D is not enough: the panel first says,
  // by name, that D will see the earlier messages, and only then is D added.
  await page.getByRole("button", { name: "Group info" }).click();
  const info = page.getByRole("dialog", { name: "Group info" });
  await expect(info.getByText("3 members", { exact: true })).toBeVisible();
  await info.getByRole("button", { name: "Add people" }).click();
  const adding = page.getByRole("dialog", { name: "Add people" });
  await adding.getByLabel("Username", { exact: true }).fill(d.username);
  await adding.getByRole("button", { name: "Add", exact: true }).click();
  await expect(adding.getByText(`@${d.username} will be able to see all earlier messages in this chat.`)).toBeVisible();
  const added = page.waitForResponse(
    (r) => r.url().endsWith(`/api/v1/conversations/${groupId}/members`) && r.request().method() === "POST",
  );
  await adding.getByRole("button", { name: "Add", exact: true }).click();
  expect((await added).status()).toBe(200);
  // Back on the member list, which now counts and names D.
  await expect(info.getByText("4 members", { exact: true })).toBeVisible();
  await expect(info.getByText(`@${d.username}`)).toBeVisible();

  // --- Persisted for D: D's own inbox (API read with D's token) holds the group
  // with all four in it, and D can list the message written before D joined.
  // D's unread count is deliberately not asserted: whether earlier messages
  // count as unread for a newcomer is the backend's rule, not this flow's.
  const joined = (await groupInboxFor(request, d.token)).filter((row) => row.id === groupId);
  expect(joined).toHaveLength(1);
  expect(joined[0].kind).toBe("group");
  expect(memberIds(joined[0])).toEqual([a.id, b.id, c.id, d.id].sort());
  const earlier = await conversationMessages(request, d.token, groupId);
  expect(earlier.messages.map((m) => m.body)).toContain(firstMessage);

  // --- C leaves through the UI, in a browser of C's own: Group info → Leave
  // group → a confirmation that says it cannot be undone → back to the inbox,
  // where the group is no longer listed.
  const ctxC = await browser.newContext();
  try {
    const pageC = await ctxC.newPage();
    await login(pageC, c.email);
    await openGroupFromInbox(pageC, title, groupId);
    await pageC.getByRole("button", { name: "Group info" }).click();
    await pageC.getByRole("dialog", { name: "Group info" }).getByRole("button", { name: "Leave group" }).click();
    const confirm = pageC.getByRole("dialog", { name: "Leave this group?" });
    await expect(confirm.getByText(/won't be able to add you back/)).toBeVisible();
    const left = pageC.waitForResponse(
      (r) => r.url().endsWith(`/api/v1/conversations/${groupId}/members/${c.id}`) && r.request().method() === "DELETE",
    );
    await confirm.getByRole("button", { name: "Leave group" }).click();
    expect((await left).status()).toBe(204);
    await expect(pageC).toHaveURL(/\/messages$/);
    await expect(pageC.getByRole("link", { name: title })).toHaveCount(0);
  } finally {
    await ctxC.close();
  }

  // --- Leaving is final. To C the group is now what it is to a stranger: 404 on
  // the conversation and on its messages, and gone from the inbox. The owner
  // cannot add C back (409). The three who stayed are the group's members.
  expect(await conversationStatus(request, groupId, c.token)).toBe(404);
  expect(await messagesStatus(request, groupId, c.token)).toBe(404);
  expect((await groupInboxFor(request, c.token)).some((row) => row.id === groupId)).toBe(false);
  expect(await addGroupMemberStatus(request, groupId, a.token, c.id)).toBe(409);
  const remaining = (await groupInboxFor(request, d.token)).filter((row) => row.id === groupId);
  expect(remaining).toHaveLength(1);
  expect(memberIds(remaining[0])).toEqual([a.id, b.id, d.id].sort());

  // --- D signs in, finds the group in the inbox and reads the message written
  // before D was a member: the part of "can see earlier messages" a person sees.
  const ctxD = await browser.newContext();
  try {
    const pageD = await ctxD.newPage();
    await login(pageD, d.email);
    await openGroupFromInbox(pageD, title, groupId);
    await expect(pageD.getByRole("log").getByText(firstMessage)).toBeVisible();
  } finally {
    await ctxD.close();
  }
});
