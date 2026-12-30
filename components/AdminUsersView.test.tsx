// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminUsers: vi.fn(),
  clearUserLoginLockout: vi.fn(),
  toast: vi.fn(),
  updateAdminUser: vi.fn(),
  createAccountSanction: vi.fn(() => Promise.resolve()),
  listAccountSanctions: vi.fn(() => Promise.resolve({ sanctions: [] })),
  deleteAdminUser: vi.fn(),
  transferInstanceOwnership: vi.fn(),
  removeAdminUserMFA: vi.fn(),
  createAdminUserPasswordResetLink: vi.fn(),
  createAdminUser: vi.fn(),
  reloadUser: vi.fn(),
  // The signed-in viewer, mutable so a test can be the OWNER rather than just
  // an admin — the ownership-transfer control turns on exactly that difference.
  session: { user: { id: "admin-1", role: "admin" } } as { user: Record<string, unknown> },
}));

// A stub that really re-renders on navigation: the list window lives in the URL
// now, so "did paging refetch" is only a real assertion if replace() propagates.
vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/RoleGate", () => ({
  RoleGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ ...mocks.session, reloadUser: mocks.reloadUser }),
}));
vi.mock("@/lib/api", () => ({
  api: {
    getAdminUsers: mocks.getAdminUsers,
    clearUserLoginLockout: mocks.clearUserLoginLockout,
    updateAdminUser: mocks.updateAdminUser,
    createAccountSanction: mocks.createAccountSanction,
    listAccountSanctions: mocks.listAccountSanctions,
    liftAccountSuspension: vi.fn(),
    deleteAdminUser: mocks.deleteAdminUser,
    transferInstanceOwnership: mocks.transferInstanceOwnership,
    removeAdminUserMFA: mocks.removeAdminUserMFA,
    createAdminUserPasswordResetLink: mocks.createAdminUserPasswordResetLink,
    createAdminUser: mocks.createAdminUser,
  },
  errorMessage: (_error: unknown, fallback: string) => fallback,
}));

vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

import { AdminUsersView } from "@/components/AdminUsersView";
import { navigation } from "@/lib/test-navigation";

// The instance from the bug report: 4,649 accounts, 10 to a page.
const TOTAL = 4649;
const PAGE = 10;

function account(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `user-${index}`,
    username: `person${index}`,
    display_name: `Person ${index}`,
    email: `person${index}@example.com`,
    email_verified: true,
    role: "user" as const,
    is_active: true,
    bypass_quarantine: false,
    storage_used_bytes: 0,
    storage_quota_bytes: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** A page of `count` accounts starting at `offset`, out of `total`. */
function page(offset: number, count: number, total = TOTAL) {
  return {
    users: Array.from({ length: count }, (_, i) => account(offset + i)),
    total,
    limit: PAGE,
    offset,
  };
}

beforeEach(() => {
  navigation.reset("/admin/users");
  mocks.getAdminUsers.mockReset();
  mocks.clearUserLoginLockout.mockReset();
  mocks.toast.mockReset();
  mocks.updateAdminUser.mockReset();
  mocks.deleteAdminUser.mockReset();
  mocks.transferInstanceOwnership.mockReset();
  mocks.reloadUser.mockReset();
  mocks.reloadUser.mockResolvedValue(undefined);
  mocks.transferInstanceOwnership.mockResolvedValue({
    new_owner_id: "admin-2",
    new_owner_username: "avery",
    former_owner_id: "owner-1",
    former_owner_username: "mona",
  });
  // Every test that does not opt in stays an ordinary admin.
  mocks.session = { user: { id: "admin-1", role: "admin" } };
});

afterEach(() => cleanup());

/** The arguments of the Nth getAdminUsers call, which is the Nth page request. */
function requestedPage(call: number) {
  return mocks.getAdminUsers.mock.calls[call]?.[0];
}

describe("AdminUsersView pagination", () => {
  it("asks for one page and reports where in the instance it is", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, PAGE));
    render(<AdminUsersView />);

    await screen.findByRole("navigation", { name: "Paginate users" });
    expect(requestedPage(0)).toMatchObject({ limit: PAGE, offset: 0 });
    expect(screen.getByText("1–10 of 4649")).toBeTruthy();
    // Nothing before the first page.
    expect(screen.getByRole("button", { name: "Previous" }).hasAttribute("disabled")).toBe(true);
  });

  it("pages forward and back over limit/offset", async () => {
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE));
    render(<AdminUsersView />);
    await screen.findByText("1–10 of 4649");

    mocks.getAdminUsers.mockResolvedValueOnce(page(PAGE, PAGE));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("11–20 of 4649");
    expect(requestedPage(1)).toMatchObject({ offset: PAGE });
    // The second page can go both ways.
    expect(screen.getByRole("button", { name: "Previous" }).hasAttribute("disabled")).toBe(false);

    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE));
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByText("1–10 of 4649");
    expect(requestedPage(2)).toMatchObject({ offset: 0 });
  });

  it("stops at the last page", async () => {
    // 4,649 accounts, 10 to a page: the last page starts at 4,640 and holds 9.
    mocks.getAdminUsers.mockResolvedValue(page(4640, 9));
    render(<AdminUsersView />);

    await screen.findByText("4641–4649 of 4649");
    expect(screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);
  });

  it("keeps the readout and the size picker even when everything fits on one page", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, 3, 3));
    render(<AdminUsersView />);

    await screen.findByRole("button", { name: /^Open person0(?!\d)/ });
    // Both steps are dead ends, but the rows-per-page picker is the only way to
    // change the page size — hiding it here would strand it.
    expect(screen.getByText("1–3 of 3")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Rows per page" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);
  });

  it("changes the page size and starts the new-sized window at the top", async () => {
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE));
    render(<AdminUsersView />);
    await screen.findByText("1–10 of 4649");

    mocks.getAdminUsers.mockResolvedValueOnce({ ...page(0, 20), limit: 20 });
    fireEvent.change(screen.getByRole("combobox", { name: "Rows per page" }), {
      target: { value: "20" },
    });

    await waitFor(() => expect(mocks.getAdminUsers).toHaveBeenCalledTimes(2));
    expect(requestedPage(1)).toMatchObject({ limit: 20, offset: 0 });
  });

  it("puts the window in the URL, so a page is a link", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, PAGE));
    render(<AdminUsersView />);
    await screen.findByText("1–10 of 4649");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(navigation.lastUrl()).toBe("/admin/users?offset=10");
  });

  it("keeps the pager on an empty page past the first, so the operator can get back", async () => {
    // What deleting the last account on the last page leaves behind.
    mocks.getAdminUsers.mockResolvedValue(page(4600, 0, 4600));
    render(<AdminUsersView />);

    await screen.findByText("Nothing on this page");
    expect(screen.getByRole("button", { name: "Previous" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("AdminUsersView search", () => {
  it("resets to the first page when the search changes", async () => {
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE));
    render(<AdminUsersView />);
    await screen.findByText("1–10 of 4649");

    mocks.getAdminUsers.mockResolvedValueOnce(page(PAGE, PAGE));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("11–20 of 4649");

    // Searching from page 2 must not ask for offset 10 of a result set that has
    // no page 2 — that would answer with an empty page reading as "no matches".
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, 2, 2));
    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "ada" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => expect(mocks.getAdminUsers).toHaveBeenCalledTimes(3));
    expect(requestedPage(2)).toMatchObject({ q: "ada", offset: 0 });
  });

  it("clearing the search also returns to the first page", async () => {
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, 2, 2));
    render(<AdminUsersView />);
    await screen.findByRole("button", { name: /^Open person0(?!\d)/ });

    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "ada" } });
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, 1, 1));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.getAdminUsers).toHaveBeenCalledTimes(2));

    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(mocks.getAdminUsers).toHaveBeenCalledTimes(3));
    expect(requestedPage(2)).toMatchObject({ q: undefined, offset: 0 });
  });

  it("tracks the total of the filtered set, not the instance", async () => {
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE));
    render(<AdminUsersView />);
    await screen.findByText("1–10 of 4649");

    // The backend counts with the request's own q, so a filtered page reports
    // the size of its own result set.
    mocks.getAdminUsers.mockResolvedValueOnce(page(0, PAGE, 250));
    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "ada" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    await screen.findByText("1–10 of 250");
  });
});

describe("AdminUsersView account filters", () => {
  const counts = { all: TOTAL, staff: 12, deactivated: 26 };

  it("shows search-wide counts even when the current page has no staff", async () => {
    mocks.getAdminUsers.mockResolvedValue({ ...page(0, PAGE), counts });
    render(<AdminUsersView />);
    expect(await screen.findByRole("button", { name: "All, 4649" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Staff, 12" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deactivated, 26" })).toBeTruthy();
  });

  it("finds staff beyond the current page, preserving the search and resetting the offset", async () => {
    navigation.reset("/admin/users", "q=person&offset=10");
    mocks.getAdminUsers.mockResolvedValueOnce({ ...page(10, PAGE), counts });
    render(<AdminUsersView />);
    const chip = await screen.findByRole("button", { name: "Staff, 12" });
    mocks.getAdminUsers.mockResolvedValueOnce({
      ...page(0, PAGE, 12), users: Array.from({ length: PAGE }, (_, i) => account(42 + i, { role: "moderator" })), counts,
    });
    fireEvent.click(chip);
    expect(await screen.findByRole("button", { name: /^Open person42(?!\d)/ })).toBeTruthy();
    expect(requestedPage(1)).toMatchObject({ q: "person", filter: "staff", offset: 0 });
    expect(screen.getByText("1–10 of 12")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Staff, 12" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("distinguishes an empty deactivated group from an empty instance", async () => {
    navigation.reset("/admin/users", "filter=deactivated");
    mocks.getAdminUsers.mockResolvedValue({ ...page(0, 0, 0), counts: { ...counts, deactivated: 0 } });
    render(<AdminUsersView />);
    expect(await screen.findByText("No matching users")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All, 4649" })).toBeTruthy();
    expect(requestedPage(0)).toMatchObject({ filter: "deactivated" });
  });
});

// A hard-deleted account is not a deactivated one. The A12 deletion slice found
// the console listing a tombstone as `deleted-<suffix>` with working Reactivate
// and Delete actions: Reactivate republished a public profile for an account
// that had asked to be erased, restoring nothing, and Delete on an already-gone
// row is a 404. Core now refuses the reactivation (422) and reports deleted_at;
// this is the half that stops the operator being offered the action at all.
describe("AdminUsersView tombstones", () => {
  const deleted = () =>
    account(0, {
      username: "deleted-312a3b06",
      display_name: "",
      is_active: false,
      deleted_at: "2026-09-05T10:00:00Z",
    });

  it("labels a deleted account Deleted, not Deactivated", async () => {
    mocks.getAdminUsers.mockResolvedValue({ users: [deleted()], total: 1, limit: PAGE, offset: 0 });
    render(<AdminUsersView />);

    // The table row's own status cell — not the "Deactivated" facet chip, which
    // is a filter label and stays whatever the page holds.
    const row = await screen.findByRole("button", { name: /^Open deleted-312a3b06(?!\d)/ });
    expect(row.textContent).toContain("Deleted");
    expect(row.textContent).not.toContain("Deactivated");
  });

  it("offers no Reactivate and no Delete on a tombstone", async () => {
    mocks.getAdminUsers.mockResolvedValue({ users: [deleted()], total: 1, limit: PAGE, offset: 0 });
    render(<AdminUsersView />);
    await screen.findByRole("button", { name: /^Open deleted-312a3b06(?!\d)/ });

    expect(screen.queryAllByRole("button", { name: /^Reactivate/ })).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: /^Delete (account|permanently): / })).toHaveLength(0);
    // The row is still there to read, and it says why nothing can be done to it.
    expect(screen.getAllByText(/permanently deleted/i).length).toBeGreaterThan(0);
  });

  it("still offers both actions on a merely deactivated account", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [account(0, { is_active: false, deleted_at: null })],
      total: 1,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);

    expect((await screen.findAllByRole("button", { name: /^Reactivate/ })).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /^Delete (account|permanently): / }).length).toBeGreaterThan(0);
  });
});

// PATCH /admin/users/{id} has accepted email_verified and bypass_quarantine
// since §10/§11, and the console displayed both as read-only facts — an admin
// could see that an account was unverified or quarantine-exempt and had no way
// to change it without curl.
describe("AdminUsersView account flags", () => {
  it("marks an address verified and revokes it again", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [account(0, { email_verified: false })],
      total: 1,
      limit: PAGE,
      offset: 0,
    });
    mocks.updateAdminUser.mockResolvedValue(account(0, { email_verified: true }));
    render(<AdminUsersView />);

    const [toggle] = await screen.findAllByRole("switch", { name: /Email verified for person0/ });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(mocks.updateAdminUser).toHaveBeenCalledWith("user-0", { email_verified: true }),
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("switch", { name: /Email verified for person0/ })[0].getAttribute("aria-checked"),
      ).toBe("true"),
    );

    fireEvent.click(screen.getAllByRole("switch", { name: /Email verified for person0/ })[0]);
    await waitFor(() =>
      expect(mocks.updateAdminUser).toHaveBeenLastCalledWith("user-0", { email_verified: false }),
    );
  });

  it("exempts an account from the new-upload quarantine", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [account(0, { bypass_quarantine: false })],
      total: 1,
      limit: PAGE,
      offset: 0,
    });
    mocks.updateAdminUser.mockResolvedValue(account(0, { bypass_quarantine: true }));
    render(<AdminUsersView />);

    const [toggle] = await screen.findAllByRole("switch", {
      name: /Exempt person0 from new-upload quarantine/,
    });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(mocks.updateAdminUser).toHaveBeenCalledWith("user-0", { bypass_quarantine: true }),
    );
  });

  it("offers neither flag on a tombstone", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [account(0, { deleted_at: "2026-09-05T10:00:00Z", is_active: false })],
      total: 1,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);
    await screen.findByRole("button", { name: /^Open person0(?!\d)/ });

    expect(screen.queryAllByRole("switch")).toHaveLength(0);
  });
});

/** The desktop console pane, so a query cannot match the mobile card list too. */
function desktop() {
  return within(screen.getByTestId("admin-users-desktop"));
}

// A16: an ordinary admin demoted the instance owner and got 200 from core.
// `is_owner` now marks that account, and the console must refuse to offer the
// three actions the server refuses — with the reason, not a silently dead
// control. The server refuses regardless of the DOM; this is the half that
// stops an admin discovering the rule by being rejected.
describe("AdminUsersView owner protection", () => {
  const owner = (overrides: Record<string, unknown> = {}) =>
    account(0, { id: "owner-1", username: "mona", role: "admin", is_owner: true, ...overrides });
  const otherAdmin = (overrides: Record<string, unknown> = {}) =>
    account(1, { id: "admin-2", username: "avery", role: "admin", ...overrides });

  it("badges the owner and nobody else", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [owner(), otherAdmin()],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);

    const ownerRow = await screen.findByRole("button", { name: /^Open mona(?!\d)/ });
    expect(ownerRow.textContent).toContain("owner");
    expect(screen.getByRole("button", { name: /^Open avery(?!\d)/ }).textContent).not.toContain("owner");
  });

  it("disables role, deactivation and deletion on the owner, and says why", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [owner(), otherAdmin()],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);

    fireEvent.click(await screen.findByRole("button", { name: /^Open mona(?!\d)/ }));

    expect((desktop().getByRole("button", { name: "Ban mona" }) as HTMLButtonElement).disabled).toBe(true);
    expect((desktop().getByRole("button", { name: "Delete account: mona" }) as HTMLButtonElement).disabled).toBe(true);
    // The three-way role control is replaced by a static pill, exactly as it is
    // for the admin's own row.
    expect(desktop().queryByRole("radiogroup", { name: "Role for mona" })).toBeNull();
    expect(desktop().queryByText(/instance owner/i)).not.toBeNull();
  });

  it("leaves the quota and the two flags editable on the owner", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [owner({ email_verified: false }), otherAdmin()],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    mocks.updateAdminUser.mockResolvedValue(owner({ email_verified: true }));
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open mona(?!\d)/ }));

    const toggle = desktop().getByRole("switch", { name: /Email verified for mona/ });
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(mocks.updateAdminUser).toHaveBeenCalledWith("owner-1", { email_verified: true }),
    );
  });

  it("sets, shows and resets the per-user daily upload quota", async () => {
    const GIB = 1024 ** 3;
    mocks.getAdminUsers.mockResolvedValue({
      users: [account(1, { daily_quota_bytes: 2 * GIB, daily_used_bytes: GIB })],
      total: 1,
      limit: PAGE,
      offset: 0,
    });
    mocks.updateAdminUser.mockResolvedValue(account(1, { daily_quota_bytes: 5 * GIB }));
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open person1(?!\d)/ }));

    // The card shows the trailing-24h usage against the override.
    expect(desktop().getByText("Daily upload quota")).toBeTruthy();
    expect(desktop().getByText(/1.0 GB of 2.0 GB/)).toBeTruthy();

    fireEvent.click(desktop().getByRole("button", { name: "Change daily quota: person1" }));
    fireEvent.change(desktop().getByRole("spinbutton", { name: "Daily upload quota in GB for person1" }), {
      target: { value: "5" },
    });
    fireEvent.click(desktop().getByRole("button", { name: "Save daily upload quota for person1" }));
    await waitFor(() =>
      expect(mocks.updateAdminUser).toHaveBeenCalledWith("user-1", { daily_quota_bytes: 5 * GIB }),
    );

    // Reset sends null on the daily field only.
    fireEvent.click(desktop().getByRole("button", { name: "Reset to default: person1, daily upload quota" }));
    await waitFor(() =>
      expect(mocks.updateAdminUser).toHaveBeenCalledWith("user-1", { daily_quota_bytes: null }),
    );
  });

  it("does not restrain a plain admin who is not the owner", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [owner(), otherAdmin()],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open avery(?!\d)/ }));

    expect((desktop().getByRole("button", { name: "Delete account: avery" }) as HTMLButtonElement).disabled).toBe(false);
    expect((desktop().getByRole("button", { name: "Delete account: avery" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

// The last-admin guard's console half. It is deliberately conservative: the
// accounts endpoint filters by search text only, so a paged or searched view
// cannot prove how many admins the instance has, and claiming "last admin"
// there would be a guess. The server refuses either way.
describe("AdminUsersView last-admin guard", () => {
  const soleAdmin = () => account(0, { id: "admin-9", username: "mona", role: "admin" });

  it("disables the guarded actions on the only admin when the page is the whole instance", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [soleAdmin(), account(1, { username: "bob" })],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open mona(?!\d)/ }));

    expect((desktop().getByRole("button", { name: "Ban mona" }) as HTMLButtonElement).disabled).toBe(true);
    expect((desktop().getByRole("button", { name: "Delete account: mona" }) as HTMLButtonElement).disabled).toBe(true);
    expect(desktop().queryByText(/last active administrator/i)).not.toBeNull();
  });

  it("says nothing about the last admin when the page is only part of the instance", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [account(0, { id: "admin-9", username: "solo", role: "admin" })],
      total: 4649,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open solo(?!\d)/ }));

    // One admin on this page proves nothing about the other 4,648 accounts.
    expect((desktop().getByRole("button", { name: "Delete account: solo" }) as HTMLButtonElement).disabled).toBe(false);
    expect(desktop().queryByText(/last active administrator/i)).toBeNull();
  });

  it("releases the guard once a second live admin is on the page", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [
        account(0, { id: "admin-8", username: "mona", role: "admin" }),
        account(1, { id: "admin-9", username: "avery", role: "admin" }),
      ],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open avery(?!\d)/ }));

    expect((desktop().getByRole("button", { name: "Delete account: avery" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not count a deactivated admin as the safety net", async () => {
    mocks.getAdminUsers.mockResolvedValue({
      users: [
        account(0, { id: "admin-8", username: "mona", role: "admin" }),
        account(1, { id: "admin-9", username: "avery", role: "admin", is_active: false }),
      ],
      total: 2,
      limit: PAGE,
      offset: 0,
    });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open mona(?!\d)/ }));

    expect((desktop().getByRole("button", { name: "Ban mona" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// The A16 ruling's console half. `users.is_owner` has one slot and only its
// holder can move it, so before this control an owner who closed their account
// took the instance's ownership with them and the repair was a hand-written
// database UPDATE. The control is the OWNER's alone — an ordinary admin calling
// the route is 403 owner_only — and it must not be offered to a target the
// server would refuse.
describe("AdminUsersView ownership transfer", () => {
  const owner = (overrides: Record<string, unknown> = {}) =>
    account(0, { id: "owner-1", username: "mona", role: "admin", is_owner: true, ...overrides });
  const otherAdmin = (overrides: Record<string, unknown> = {}) =>
    account(1, { id: "admin-2", username: "avery", role: "admin", ...overrides });

  function loadAs(viewer: Record<string, unknown>, users: Record<string, unknown>[]) {
    mocks.session = { user: viewer };
    mocks.getAdminUsers.mockResolvedValue({ users, total: users.length, limit: PAGE, offset: 0 });
  }

  it("offers the transfer to the owner, on another admin", async () => {
    loadAs({ id: "owner-1", role: "admin", is_owner: true }, [owner(), otherAdmin()]);
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open avery(?!\d)/ }));

    const control = desktop().getByRole("button", { name: /transfer ownership/i });
    expect(control).toBeTruthy();
    // The consequences are stated before the password is asked for: the caller
    // keeps admin, loses the owner protection, and cannot undo it themselves.
    const pane = screen.getByTestId("admin-users-desktop").textContent ?? "";
    expect(pane).toContain("You stay an administrator");
    expect(pane).toContain("not be able to transfer ownership again");

    fireEvent.change(desktop().getByLabelText(/your password/i), {
      target: { value: "supersecret" },
    });
    fireEvent.click(control);
    await waitFor(() =>
      expect(mocks.transferInstanceOwnership).toHaveBeenCalledWith({
        user_id: "admin-2",
        password: "supersecret",
      }),
    );
    // Two things have to refresh, and both were caught missing in Chromium: the
    // LIST, or the OWNER badge stays on the caller; and the SESSION, or the
    // caller — who is no longer the owner — is still offered a transfer that
    // core would answer 403 owner_only.
    await waitFor(() => expect(mocks.reloadUser).toHaveBeenCalled());
    await waitFor(() => expect(mocks.getAdminUsers.mock.calls.length).toBeGreaterThan(1));
  });

  it("does not offer it to an ordinary admin at all", async () => {
    loadAs({ id: "admin-2", role: "admin" }, [owner(), otherAdmin()]);
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open mona(?!\d)/ }));

    expect(desktop().queryByRole("button", { name: /transfer ownership/i })).toBeNull();
    expect(mocks.transferInstanceOwnership).not.toHaveBeenCalled();
  });

  it("does not offer the owner their own account", async () => {
    loadAs({ id: "owner-1", role: "admin", is_owner: true }, [owner(), otherAdmin()]);
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open mona(?!\d)/ }));

    expect(desktop().queryByRole("button", { name: /transfer ownership/i })).toBeNull();
  });

  it("disables it with a reason for an ineligible target, and asks for no password", async () => {
    for (const [target, reason] of [
      [
        account(2, { id: "user-3", username: "bob", role: "user" }),
        "Change this account's role first.",
      ],
      [
        account(3, { id: "admin-4", username: "pat", role: "admin", is_active: false }),
        "Ownership can only go to an active account",
      ],
    ] as const) {
      loadAs({ id: "owner-1", role: "admin", is_owner: true }, [owner(), target]);
      render(<AdminUsersView />);
      fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^Open ${target.username}(?!\\d)`) }));

      const control = desktop().getByRole("button", {
        name: /transfer ownership/i,
      }) as HTMLButtonElement;
      expect(control.disabled).toBe(true);
      expect(screen.getByTestId("admin-users-desktop").textContent ?? "").toContain(reason);
      expect(desktop().queryByLabelText(/your password/i)).toBeNull();
      cleanup();
    }
    expect(mocks.transferInstanceOwnership).not.toHaveBeenCalled();
  });
});

// A05 ruling 2. Before this the console showed nothing at all about two-factor:
// an operator could neither see who had it on nor help a user who had lost both
// their authenticator and their recovery codes, because self-service removal
// needs the account's own password AND a session that account can no longer get.
// The recovery of last resort was a database edit.
describe("AdminUsersView second factor", () => {
  beforeEach(() => {
    mocks.session = { user: { id: "admin-1", role: "admin" } };
    mocks.removeAdminUserMFA.mockReset();
  });

  function loadOne(overrides: Record<string, unknown>) {
    const user = account(0, { id: "user-9", username: "ada", ...overrides });
    mocks.getAdminUsers.mockResolvedValue({ users: [user], total: 1, limit: PAGE, offset: 0 });
  }

  it("shows whether an account has a second factor, and removes it", async () => {
    mocks.removeAdminUserMFA.mockResolvedValue(undefined);
    loadOne({ mfa_enabled: true });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open ada(?!\d)/ }));

    const pane = () => screen.getByTestId("admin-users-desktop").textContent ?? "";
    expect(pane()).toContain("Two-factor");
    // The consequences are stated before the password is asked for, and the
    // one thing an admin must NEVER be offered is stated too.
    expect(pane()).toContain("signs out every device");
    expect(pane()).toContain("never see their secret");

    fireEvent.change(desktop().getByLabelText(/your password/i), {
      target: { value: "supersecret" },
    });
    fireEvent.click(desktop().getByRole("button", { name: /remove second factor for ada/i }));

    await waitFor(() =>
      expect(mocks.removeAdminUserMFA).toHaveBeenCalledWith("user-9", {
        password: "supersecret",
      }),
    );
    // The row reflects the removal without a re-fetch: the endpoint answers 204
    // with no body on purpose, so there is no server view to replace it with.
    await waitFor(() => expect(pane()).toContain("Removed."));
  });

  it("disables the action with a reason when the account has no second factor", async () => {
    loadOne({ mfa_enabled: false });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open ada(?!\d)/ }));

    const control = desktop().getByRole("button", {
      name: /remove second factor for ada/i,
    }) as HTMLButtonElement;
    expect(control.disabled).toBe(true);
    expect(screen.getByTestId("admin-users-desktop").textContent ?? "").toContain(
      "This account has no second factor.",
    );
    // No password field on a control that cannot fire.
    expect(desktop().queryByLabelText(/your password/i)).toBeNull();
    expect(mocks.removeAdminUserMFA).not.toHaveBeenCalled();
  });

  it("offers nothing on a tombstone", async () => {
    loadOne({ mfa_enabled: true, deleted_at: "2026-02-02T00:00:00Z" });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open ada(?!\d)/ }));

    expect(
      desktop().queryByRole("button", { name: /remove second factor for ada/i }),
    ).toBeNull();
  });
});

// Recovery for a user on an instance with no mail: the console mints a one-time
// link (the dialog itself is covered in admin/PasswordResetLinkCard.test.tsx).
// Core refuses the owner, staff and inactive targets, so the console offers the
// action only where it can work.
describe("AdminUsersView password reset link", () => {
  beforeEach(() => {
    mocks.session = { user: { id: "admin-1", role: "admin" } };
    mocks.createAdminUserPasswordResetLink.mockReset();
  });

  async function openAccount(overrides: Record<string, unknown>) {
    const user = account(0, { id: "user-9", username: "ada", ...overrides });
    mocks.getAdminUsers.mockResolvedValue({ users: [user], total: 1, limit: PAGE, offset: 0 });
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open ada(?!\d)/ }));
  }

  const action = () =>
    desktop().queryByRole("button", { name: /create password reset link for ada/i });

  it("offers the action on an ordinary account and opens the password prompt", async () => {
    await openAccount({});
    fireEvent.click(action()!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(mocks.createAdminUserPasswordResetLink).not.toHaveBeenCalled();
  });

  it.each([["moderator"], ["admin"]])("does not offer it on a %s", async (role) => {
    await openAccount({ role });
    expect(action()).toBeNull();
  });

  it("does not offer it on the owner or on a tombstone", async () => {
    await openAccount({ is_owner: true, role: "admin" });
    expect(action()).toBeNull();
    cleanup();
    await openAccount({ deleted_at: "2026-02-02T00:00:00Z" });
    expect(action()).toBeNull();
  });
});

describe("AdminUsersView as a moderator", () => {
  function twoAccounts() {
    return {
      users: [
        account(1, { username: "uma" }),
        account(2, { username: "staffer", role: "moderator" }),
        account(3, { username: "banned", is_active: false, ban_reason: "spam links", banned_at: "2026-10-01T00:00:00Z" }),
      ],
      total: 3,
      limit: PAGE,
      offset: 0,
    };
  }

  beforeEach(() => {
    mocks.session = { user: { id: "mod-1", role: "moderator" } };
    mocks.getAdminUsers.mockResolvedValue(twoAccounts());
  });

  it("keeps the admin-only controls away", async () => {
    render(<AdminUsersView />);
    await screen.findAllByText("uma");
    expect(screen.queryByRole("button", { name: "Create user" })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete uma permanently/i })).toBeNull();
    expect(screen.queryByRole("group", { name: /role for uma/i })).toBeNull();
  });

  it("bans an ordinary account with a required reason", async () => {
    render(<AdminUsersView />);
    await screen.findAllByText("uma");
    fireEvent.click(screen.getByRole("button", { name: "Ban uma" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "spam" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ban uma" }));
    await waitFor(() =>
      expect(mocks.createAccountSanction).toHaveBeenCalledWith("user-1", { kind: "ban", reason: "spam" }),
    );
  });

  it("opens an ordinary account's history on demand, and never offers a staff one", async () => {
    render(<AdminUsersView />);
    await screen.findAllByText("uma");
    expect(mocks.listAccountSanctions).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Enforcement history: staffer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enforcement history: uma" }));
    await waitFor(() => expect(mocks.listAccountSanctions).toHaveBeenCalledWith("user-1", expect.anything()));
  });

  it("offers to investigate an ordinary account, never a staff one", async () => {
    render(<AdminUsersView />);
    await screen.findAllByText("uma");
    expect(screen.getByRole("link", { name: "Investigate: uma" }).getAttribute("href")).toBe("/moderation/investigate/user-1");
    expect(screen.queryByRole("link", { name: "Investigate: staffer" })).toBeNull();
  });

  it("cannot ban staff and shows a banned user's reason", async () => {
    render(<AdminUsersView />);
    await screen.findAllByText("staffer");
    expect((screen.getByRole("button", { name: "Ban staffer" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/spam links/)).toBeTruthy();
  });
});

describe("AdminUsersView create user", () => {
  it("creates an account from the toolbar and refetches the list", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, PAGE));
    mocks.createAdminUser.mockResolvedValue({
      user: account(99, { username: "nina" }),
      link_emailed: true,
      expires_at: "2026-10-02T14:30:00Z",
    });
    render(<AdminUsersView />);
    await screen.findByText("1–10 of 4649");
    expect(mocks.getAdminUsers).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Create user" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/^username/i), { target: { value: "nina" } });
    fireEvent.change(within(dialog).getByLabelText(/^email/i), { target: { value: "nina@example.test" } });
    fireEvent.change(within(dialog).getByLabelText(/your password/i), { target: { value: "fixture-typed-value" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /^create user$/i }));

    await screen.findByText(/was created/i);
    expect(mocks.createAdminUser).toHaveBeenCalledWith(
      expect.objectContaining({ username: "nina", role: "user" }),
    );
    await waitFor(() => expect(mocks.getAdminUsers).toHaveBeenCalledTimes(2));
  });
});


describe("AdminUsersView sign-in unlock", () => {
  it("unlocks an account on mobile and reports success", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, 1));
    mocks.clearUserLoginLockout.mockResolvedValue(undefined);
    render(<AdminUsersView />);
    const button = await screen.findByRole("button", { name: "Unlock sign-in for person0" });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.clearUserLoginLockout).toHaveBeenCalledWith("user-0"));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      message: "Sign-in unlocked for person0.", variant: "success",
    }));
  });

  it("also mounts the action in the desktop detail", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, 1));
    mocks.clearUserLoginLockout.mockResolvedValue(undefined);
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open person0(?!\d)/ }));
    const buttons = await screen.findAllByRole("button", { name: "Unlock sign-in for person0" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(mocks.clearUserLoginLockout).toHaveBeenCalledWith("user-0"));
  });

  it("disables duplicate requests and lets an admin retry after a failure", async () => {
    mocks.getAdminUsers.mockResolvedValue(page(0, 1));
    let reject!: (error: Error) => void;
    mocks.clearUserLoginLockout.mockImplementationOnce(() => new Promise((_, no) => { reject = no; }));
    render(<AdminUsersView />);
    fireEvent.click(await screen.findByRole("button", { name: "Unlock sign-in for person0" }));
    expect(screen.getByRole("button", { name: "Unlock sign-in for person0" }).hasAttribute("disabled")).toBe(true);
    reject(new Error("offline"));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      message: "Could not unlock sign-in. Please try again.", variant: "error",
    }));
    mocks.clearUserLoginLockout.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Unlock sign-in for person0" }));
    await waitFor(() => expect(mocks.clearUserLoginLockout).toHaveBeenCalledTimes(2));
  });

  it("does not offer the admin-only action to a moderator", async () => {
    mocks.session = { user: { id: "mod-1", role: "moderator" } };
    mocks.getAdminUsers.mockResolvedValue(page(0, 1));
    render(<AdminUsersView />);
    await screen.findByRole("button", { name: /^Open person0(?!\d)/ });
    expect(screen.queryByRole("button", { name: "Unlock sign-in for person0" })).toBeNull();
    expect(mocks.clearUserLoginLockout).not.toHaveBeenCalled();
  });
});
