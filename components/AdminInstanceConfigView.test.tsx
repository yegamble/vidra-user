// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getInstanceSettings: vi.fn(),
  updateInstanceSettings: vi.fn(),
  validateInstanceSettings: vi.fn(),
  getInstance: vi.fn(),
  getInstanceDocument: vi.fn(),
  getInfrastructure: vi.fn(),
  getVideoConfigCached: vi.fn(),
  getInstanceCached: vi.fn(),
}));

// Spread the real module (keeping ApiError, errorMessage, and the auth exports
// that RoleGate → AuthProvider need) and override only the calls this view makes.
vi.mock("@/lib/api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getInstanceSettings: mocks.getInstanceSettings,
      updateInstanceSettings: mocks.updateInstanceSettings,
      validateInstanceSettings: mocks.validateInstanceSettings,
      getInstance: mocks.getInstance,
      getInstanceDocument: mocks.getInstanceDocument,
      getInfrastructure: mocks.getInfrastructure,
    },
    getVideoConfigCached: mocks.getVideoConfigCached,
    getInstanceCached: mocks.getInstanceCached,
  };
});

import { ConfigForm } from "./AdminInstanceConfigView";

const doc = {
  settings: [
    {
      key: "instance_name",
      type: "string",
      value: "Test",
      default: "Test",
      overridden: false,
    },
    {
      key: "upload_max_size_bytes",
      type: "int",
      value: 2097152,
      default: 2097152,
      overridden: false,
    },
    {
      key: "upload_max_active_sessions_per_user",
      type: "int",
      value: 5,
      default: 5,
      overridden: false,
    },
    {
      key: "default_user_quota_bytes",
      type: "int",
      value: 0,
      default: 0,
      overridden: false,
    },
    {
      key: "import_max_height",
      type: "int",
      value: 1080,
      default: 1080,
      overridden: false,
    },
    {
      key: "imports_enabled",
      type: "bool",
      value: true,
      default: true,
      overridden: false,
    },
    {
      key: "registration_enabled",
      type: "bool",
      value: false,
      default: true,
      overridden: true,
    },
    {
      key: "registration_require_approval",
      type: "bool",
      value: false,
      default: false,
      overridden: false,
    },
  ],
};

beforeEach(() => {
  mocks.getInstanceSettings.mockResolvedValue(doc);
  mocks.getInstanceDocument.mockImplementation((name: string) =>
    Promise.resolve({ name, body: "", hash: "" }),
  );
  mocks.updateInstanceSettings.mockResolvedValue(doc);
  // Clean by default: the dry run only speaks up when a test makes it.
  mocks.validateInstanceSettings.mockResolvedValue({ fields: [] });
  mocks.getInstance.mockResolvedValue({
    name: "Test",
    federation_enabled: true,
  });
  mocks.getVideoConfigCached.mockResolvedValue({
    languages: [],
    categories: [],
  });
  mocks.getInstanceCached.mockResolvedValue({ federation_enabled: true });
  // Rejecting by default proves the wiring warns are best-effort: every other
  // test renders exactly as before the /admin/infrastructure fetch existed.
  mocks.getInfrastructure.mockRejectedValue(new Error("not served"));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminInstanceConfigView limits (VOD page)", () => {
  it("renders int limit rows as number inputs, a bytes hint, and PATCHes a JSON number", async () => {
    render(<ConfigForm page="vod" />);

    // Load completes: the int limit rows render as native number inputs.
    const sessions = await screen.findByLabelText(
      "Max concurrent uploads per user",
    );
    expect(sessions.getAttribute("type")).toBe("number");

    // A bytes-kind limit at 0 shows the "Unlimited" hint (formatBytes echo).
    // Two match here: default_user_quota_bytes (fixture row) and the W7
    // default_user_daily_quota_bytes META key (no server row yet → disabled
    // placeholder row at 0).
    expect(screen.getAllByText("Unlimited").length).toBeGreaterThan(0);

    // Editing the number field and saving sends a JSON NUMBER (not a string),
    // scoped to only the changed key.
    fireEvent.change(sessions, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      upload_max_active_sessions_per_user: 3,
    });
  });

  it("names the limit the server enforces when it overrides the configured upload cap", async () => {
    // 0 reads as "Unlimited", but a fail-closed scanning instance still
    // refuses anything over the scanner's whole-file limit. Without this note
    // an admin who lifted the cap sees a setting that looks applied and
    // uploads that still fail.
    mocks.getInstanceSettings.mockResolvedValue({
      settings: doc.settings.map((s) =>
        s.key === "upload_max_size_bytes"
          ? {
              ...s,
              value: 0,
              overridden: true,
              enforced: { value: 2147483645, reason: "malware_scan_file_limit" },
            }
          : s,
      ),
    });
    render(<ConfigForm page="vod" />);

    const note = await screen.findByText(/Enforced limit: 2\.0 GB/);
    expect(note.textContent).toContain("Malware scanning");
    expect(note.getAttribute("role")).toBe("note");

    // A draft under the limit is enforced as written: the note must not stay
    // on screen contradicting the field.
    fireEvent.change(screen.getByLabelText("Maximum upload size"), {
      target: { value: "1073741824" },
    });
    expect(screen.queryByText(/Enforced limit/)).toBeNull();
  });

  it("explains the processor limit and falls back for a reason it does not know", async () => {
    const withEnforced = (enforced: { value: number; reason: string }) => ({
      settings: doc.settings.map((s) =>
        s.key === "upload_max_size_bytes" ? { ...s, value: 0, enforced } : s,
      ),
    });
    mocks.getInstanceSettings.mockResolvedValue(
      withEnforced({ value: 21474836480, reason: "processed_upload_input_limit" }),
    );
    const first = render(<ConfigForm page="vod" />);
    const processor = await screen.findByText(/Enforced limit: 20\.0 GB/);
    expect(processor.textContent).toContain("upload processor accepts");
    first.unmount();

    mocks.getInstanceSettings.mockResolvedValue(
      withEnforced({ value: 1048576, reason: "a_reason_from_a_newer_server" }),
    );
    render(<ConfigForm page="vod" />);
    const unknown = await screen.findByText(/Enforced limit: 1\.0 MB/);
    expect(unknown.textContent).toContain("instead of the value set here");
  });

  it("shows no enforced-limit note when the configured cap is the one in force", async () => {
    render(<ConfigForm page="vod" />);
    await screen.findByLabelText("Maximum upload size");
    expect(screen.queryByText(/Enforced limit/)).toBeNull();
  });

  it("clamps a negative number entry to 0", async () => {
    render(<ConfigForm page="vod" />);
    const sessions = await screen.findByLabelText(
      "Max concurrent uploads per user",
    );
    fireEvent.change(sessions, { target: { value: "-5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      upload_max_active_sessions_per_user: 0,
    });
  });

  it("shows the server's dry-run verdict on blur and blocks saving while invalid", async () => {
    // The message is the SERVER's, word for word — the client no longer keeps a
    // copy of the rule, so whatever the dry run says is what the row shows.
    mocks.validateInstanceSettings.mockResolvedValue({
      fields: [
        {
          field: "import_max_height",
          message: "must be 0 or between 144 and 4320",
        },
      ],
    });
    render(<ConfigForm page="vod" />);
    const height = await screen.findByLabelText("Import resolution cap");

    fireEvent.change(height, { target: { value: "100" } });
    // Nothing is asked while the operator is still typing; leaving the field is
    // the signal that the value is finished enough to be judged.
    expect(mocks.validateInstanceSettings).not.toHaveBeenCalled();
    fireEvent.focusOut(height);

    expect(
      await screen.findByText(
        "must be 0 or between 144 and 4320",
        {},
        { timeout: 2000 },
      ),
    ).toBeTruthy();
    // One key per probe: sending the whole draft would pin a neighbour's
    // problem on this row.
    expect(mocks.validateInstanceSettings).toHaveBeenCalledWith(
      { import_max_height: 100 },
      expect.anything(),
    );
    const save = screen.getByRole("button", { name: "Save changes" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(save);
    expect(mocks.updateInstanceSettings).not.toHaveBeenCalled();

    // Editing clears the stale verdict at once: the operator is mid-fix and
    // should not be shouted at about the value they just replaced.
    mocks.validateInstanceSettings.mockResolvedValue({ fields: [] });
    fireEvent.change(height, { target: { value: "720" } });
    await waitFor(() =>
      expect(
        screen.queryByText("must be 0 or between 144 and 4320"),
      ).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      import_max_height: 720,
    });
  });

  it("stays silent when the dry run itself fails — the 422 is the backstop", async () => {
    mocks.validateInstanceSettings.mockRejectedValue(new Error("offline"));
    render(<ConfigForm page="vod" />);
    const height = await screen.findByLabelText("Import resolution cap");

    fireEvent.change(height, { target: { value: "100" } });
    fireEvent.focusOut(height);
    await waitFor(
      () => expect(mocks.validateInstanceSettings).toHaveBeenCalled(),
      {
        timeout: 2000,
      },
    );

    // An unreachable probe must not invent an error and block a write the
    // server would have accepted; the PATCH re-validates anyway.
    expect(
      (
        screen.getByRole("button", {
          name: "Save changes",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
  });

  it("saves a single section's changed keys via its Save section button", async () => {
    render(<ConfigForm page="vod" />);
    const sessions = await screen.findByLabelText(
      "Max concurrent uploads per user",
    );
    const height = screen.getByLabelText("Import resolution cap");

    // Dirty two different sections; the Uploads section save patches only its own.
    fireEvent.change(sessions, { target: { value: "7" } });
    fireEvent.change(height, { target: { value: "720" } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Save Uploads" }),
    );

    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      upload_max_active_sessions_per_user: 7,
    });
    // The import edit survives the section save as a pending change.
    expect(
      (screen.getByLabelText("Import resolution cap") as HTMLInputElement)
        .value,
    ).toBe("720");
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
  });
});

describe("broadcast section (General page, config-parity W3)", () => {
  const broadcastDoc = {
    settings: [
      ...doc.settings,
      {
        key: "broadcast_enabled",
        type: "bool",
        value: false,
        default: false,
        overridden: false,
      },
      {
        key: "broadcast_message",
        type: "string",
        value: "",
        default: "",
        overridden: false,
      },
      {
        key: "broadcast_level",
        type: "enum",
        value: "info",
        default: "info",
        overridden: false,
        options: ["info", "warning", "error"],
      },
      {
        key: "broadcast_dismissable",
        type: "bool",
        value: false,
        default: false,
        overridden: false,
      },
    ],
  };

  beforeEach(() => {
    mocks.getInstanceSettings.mockResolvedValue(broadcastDoc);
    mocks.updateInstanceSettings.mockResolvedValue(broadcastDoc);
  });

  it("discloses message, level, and dismissable only once the master toggle is on", async () => {
    render(<ConfigForm page="general" />);
    const master = await screen.findByRole("switch", {
      name: "Display a message on every page",
    });
    // Children hidden while broadcast_enabled is off…
    expect(screen.queryByLabelText("Message", { exact: true })).toBeNull();
    expect(screen.queryByRole("group", { name: "Style" })).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Viewers can dismiss the message" }),
    ).toBeNull();

    // …and appear (message textarea, level picker, dismissable toggle) once on.
    fireEvent.click(master);
    expect(
      await screen.findByLabelText("Message", { exact: true }),
    ).toBeTruthy();
    const style = screen.getByRole("group", { name: "Style" });
    expect(style.querySelectorAll("button").length).toBe(3);
    expect(
      screen.getByRole("button", { name: "Info" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("switch", { name: "Viewers can dismiss the message" }),
    ).toBeTruthy();
  });

  it("saves the broadcast slice as one patch: bool + markdown string + level enum", async () => {
    render(<ConfigForm page="general" />);
    fireEvent.click(
      await screen.findByRole("switch", {
        name: "Display a message on every page",
      }),
    );
    fireEvent.change(await screen.findByLabelText("Message", { exact: true }), {
      target: { value: "Maintenance **tonight**." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Warning" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      broadcast_enabled: true,
      broadcast_message: "Maintenance **tonight**.",
      broadcast_level: "warning",
    });
  });

  it("previews the broadcast message through the shared markdown modal", async () => {
    render(<ConfigForm page="general" />);
    fireEvent.click(
      await screen.findByRole("switch", {
        name: "Display a message on every page",
      }),
    );
    fireEvent.change(await screen.findByLabelText("Message", { exact: true }), {
      target: { value: "## Heads up\n\nBe **ready**." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview Message" }));
    expect(
      await screen.findByRole("heading", { name: "Heads up", level: 2 }),
    ).toBeTruthy();
    expect(screen.getByText("ready").tagName).toBe("STRONG");
  });
});

describe("page placement and progressive disclosure", () => {
  it("renders only this page's keys (instance_name is General, not VOD)", async () => {
    render(<ConfigForm page="vod" />);
    await screen.findByLabelText("Max concurrent uploads per user");
    expect(screen.queryByLabelText("Name", { exact: true })).toBeNull();
  });

  it("hides a child setting until its parent toggle is on, then indents it", async () => {
    render(<ConfigForm page="general" />);
    // registration_enabled is off in the doc → the approval child is hidden.
    const parent = await screen.findByRole("switch", {
      name: "Allow new registrations",
    });
    expect(
      screen.queryByRole("switch", {
        name: "Require approval for new accounts",
      }),
    ).toBeNull();

    fireEvent.click(parent);
    expect(
      await screen.findByRole("switch", {
        name: "Require approval for new accounts",
      }),
    ).toBeTruthy();
  });

  it("shows the config default next to the Overridden badge", async () => {
    render(<ConfigForm page="general" />);
    await screen.findByRole("switch", { name: "Allow new registrations" });
    // registration_enabled is overridden (value false, default true).
    expect(screen.getByText("Overridden")).toBeTruthy();
    expect(screen.getByText("Default: on")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reset to default" }),
    ).toBeTruthy();
  });

  it("renders an unknown key into the Advanced page's Other settings", async () => {
    mocks.getInstanceSettings.mockResolvedValue({
      settings: [
        ...doc.settings,
        {
          key: "mystery_knob",
          type: "bool",
          value: true,
          default: false,
          overridden: false,
        },
      ],
    });
    render(<ConfigForm page="advanced" />);
    expect(
      await screen.findByRole("switch", { name: "mystery_knob" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Other settings" }),
    ).toBeTruthy();
  });

  it("honors server page/section metadata for keys this client has never seen", async () => {
    mocks.getInstanceSettings.mockResolvedValue({
      settings: [
        {
          key: "clamav_enabled",
          type: "bool",
          value: true,
          default: true,
          overridden: false,
          page: "vod",
          section: "transcoding",
        },
      ],
    });
    render(<ConfigForm page="vod" />);
    // A genuinely-unknown server key auto-renders under the section the server
    // names, keyed only by its raw id (no META label yet).
    expect(
      await screen.findByRole("switch", { name: "clamav_enabled" }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Transcoding" })).toBeTruthy();
  });

  it("renders the federation gates with ActivityPub protocol badges (config-parity W12)", async () => {
    // The four inbox gates are curated META now, so the federation page is no
    // longer empty even when the backend returns no federation rows: they render
    // as disabled placeholder rows, each carrying an ActivityPub protocol badge.
    render(<ConfigForm page="federation" />);
    expect(await screen.findByText("Accept remote comments")).toBeTruthy();
    expect(screen.getByText("Allow remote followers")).toBeTruthy();
    expect(screen.getByText("Require follower approval")).toBeTruthy();
    expect(screen.getByText("Auto-follow back")).toBeTruthy();
    // Exactly the four gates carry the badge; the remote-search keys do not.
    expect(screen.getAllByText("ActivityPub")).toHaveLength(4);
    expect(screen.getByText("Remote search for signed-in users")).toBeTruthy();
  });

  it("the homepage page hosts the W6 document editor panel, not registry rows", async () => {
    render(<ConfigForm page="homepage" />);
    expect(
      await screen.findByRole("group", { name: "Homepage content editor" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Homepage content")).toBeTruthy();
  });

  it("tells the editor of custom CSS and JS what the enforced Content-Security-Policy blocks", async () => {
    // The frontend ENFORCES its CSP: a third-party @import, webfont or iframe in
    // these documents is silently blocked. Without saying so here, the owner's
    // only clue is a log line on the server.
    render(<ConfigForm page="advanced" />);
    const css = await screen.findByRole("group", { name: "Custom CSS editor" });
    expect(css.textContent).toMatch(/Content-Security-Policy/);
    expect(css.textContent).toMatch(/font/i);
    const js = screen.getByRole("group", { name: "Custom JavaScript editor" });
    expect(js.textContent).toMatch(/Content-Security-Policy/);
    expect(js.textContent).toMatch(/CSP_REPORT_ONLY/);
  });

  it("shows the federation boot note when federation is disabled at boot", async () => {
    mocks.getInstanceCached.mockResolvedValue({ federation_enabled: false });
    render(<ConfigForm page="federation" />);
    expect(await screen.findByText(/FEDERATION_ENABLED/)).toBeTruthy();
  });

  // A bootDep LOCKS the row, so its note is the whole of what the reader gets.
  // Before the Email page existed it ended on "set up mail delivery" with no
  // destination; the link comes off the same meta.bootDep as the note, so every
  // row declaring the dependency gets it, not just the ones someone edited.
  it("gives a mail-blocked row the way out, not just the diagnosis", async () => {
    mocks.getInstanceCached.mockResolvedValue({ features: { mail: false } });
    mocks.getInstanceSettings.mockResolvedValue({
      settings: [
        {
          key: "email_subject_prefix",
          type: "string",
          value: "",
          default: "",
          overridden: false,
        },
      ],
    });
    render(<ConfigForm page="customization" />);
    const row = (await screen.findByLabelText(
      "Email subject prefix",
    )) as HTMLInputElement;
    expect(row.disabled).toBe(true);
    expect(
      screen.getByRole("link", { name: /Configure email/ }).getAttribute("href"),
    ).toBe("/admin/config/email");
  });

  it("discard resets every pending edit back to the server truth", async () => {
    render(<ConfigForm page="vod" />);
    const sessions = await screen.findByLabelText(
      "Max concurrent uploads per user",
    );
    fireEvent.change(sessions, { target: { value: "9" } });
    expect(screen.getByText("1 unsaved change")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(
      (
        screen.getByLabelText(
          "Max concurrent uploads per user",
        ) as HTMLInputElement
      ).value,
    ).toBe("5");
    expect(screen.queryByText("1 unsaved change")).toBeNull();
    expect(mocks.updateInstanceSettings).not.toHaveBeenCalled();
  });
});

describe("branding panel reachability (General page, config-parity W4)", () => {
  // The real backend's placement rows for the W4 registry keys (vidra-core
  // instancesettings registry: customization/header and general/social) —
  // NOT the META fallback path. The review-caught regression: the panel must
  // not depend on a registry key landing in general/branding.
  const w4Settings = {
    settings: [
      ...doc.settings,
      {
        key: "header_hide_instance_name",
        type: "bool",
        value: false,
        default: false,
        overridden: false,
        page: "customization",
        section: "header",
      },
      {
        key: "social_meta_twitter_username",
        type: "string",
        value: "",
        default: "",
        overridden: false,
        page: "general",
        section: "social",
      },
    ],
  };

  it("renders the Branding assets panel on General even though the server homes the hide-name toggle at customization/header", async () => {
    mocks.getInstanceSettings.mockResolvedValue(w4Settings);
    const unset = { url: "", is_fallback: true };
    mocks.getInstance.mockResolvedValue({
      name: "Test",
      federation_enabled: true,
      branding: {
        avatar: unset,
        banner: unset,
        logos: {
          favicon: unset,
          header_wide: unset,
          header_square: unset,
          opengraph: unset,
        },
        hide_instance_name: false,
      },
    });
    render(<ConfigForm page="general" />);

    // Two SEQUENTIAL round trips stand between render() and this panel: the
    // form's own GET /admin/settings has to commit before the General page
    // paints its sections, and only then does InstanceBrandingManager mount and
    // fire its GET /instance. Awaiting the panel directly puts both hops — plus
    // whatever cold-start cost this test happens to carry — under ONE 1000 ms
    // `findBy` budget, which is why the test's fate depended on its position in
    // the file: shuffled to the front it pays the file's first-render warm-up
    // (~220 ms unloaded, 0.5–2.4 s under CPU contention) and blows the budget,
    // anywhere else another test has already paid it and this one lands in
    // ~20 ms. Await the section heading first — the settings-load milestone the
    // panel is nested in, exactly as the pre-W1 sibling test in this describe
    // does — so each budget covers a single hop and no position is special.
    expect(
      await screen.findByRole("heading", { name: "Branding" }),
    ).toBeTruthy();

    expect(
      await screen.findByRole("group", { name: "Branding assets" }),
    ).toBeTruthy();
    // The server-placed toggle does NOT render here…
    expect(
      screen.queryByRole("switch", {
        name: "Hide the instance name in the header",
      }),
    ).toBeNull();
    // …but the social handle (server-placed general/social) does.
    expect(
      screen.getByLabelText("X (Twitter) username for link cards"),
    ).toBeTruthy();
  });

  it("renders the hide-name toggle on Customization under the Header section", async () => {
    mocks.getInstanceSettings.mockResolvedValue(w4Settings);
    render(<ConfigForm page="customization" />);

    const toggle = await screen.findByRole("switch", {
      name: "Hide the instance name in the header",
    });
    expect(toggle).toBeTruthy();
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("heading", { name: "Header" })).toBeTruthy();
    // The branding assets panel lives on General, not here.
    expect(screen.queryByRole("group", { name: "Branding assets" })).toBeNull();
  });

  it("keeps the Branding section (with the honest pre-W1 note) when the backend returns no W4 keys and no branding block", async () => {
    render(<ConfigForm page="general" />);
    await screen.findByRole("heading", { name: "Branding" });
    expect(
      await screen.findByText(
        "Instance branding is not supported by this server yet.",
      ),
    ).toBeTruthy();
  });
});

// White-label (branding_hide_software_name). Modelled on the W4 block above,
// with the OPPOSITE placement: the server homes this key at general/branding, so
// it must land in the SAME section that hosts the InstanceBrandingManager panel.
// That section is `alwaysRender` because its content is the panel — the
// regression this guards is a renderSection that draws the panel INSTEAD of the
// section's registry rows rather than alongside them, which would leave the only
// control for this feature unreachable from the console.
describe("white-label toggle placement (General → Branding)", () => {
  const whiteLabelSettings = {
    settings: [
      ...doc.settings,
      {
        key: "branding_hide_software_name",
        type: "bool",
        value: false,
        default: false,
        overridden: false,
        page: "general",
        section: "branding",
      },
    ],
  };

  const unset = { url: "", is_fallback: true };

  beforeEach(() => {
    mocks.getInstanceSettings.mockResolvedValue(whiteLabelSettings);
    mocks.getInstance.mockResolvedValue({
      name: "Test",
      federation_enabled: true,
      branding: {
        avatar: unset,
        banner: unset,
        logos: {
          favicon: unset,
          header_wide: unset,
          header_square: unset,
          opengraph: unset,
        },
        hide_instance_name: false,
        hide_software_name: false,
      },
    });
  });

  it("renders the server-placed toggle inside Branding, beside the assets panel", async () => {
    render(<ConfigForm page="general" />);

    // Await the section heading first (the settings-load milestone) so each
    // findBy budget covers a single round trip — see the note in the W4 block.
    const heading = await screen.findByRole("heading", { name: "Branding" });
    const section = heading.closest("section");
    expect(section).not.toBeNull();

    // The panel and the registry row render TOGETHER in this one section.
    expect(await screen.findByRole("group", { name: "Branding assets" })).toBeTruthy();
    const toggle = within(section as HTMLElement).getByRole("switch", {
      name: "Hide software name",
    });
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    expect(within(section as HTMLElement).getByRole("group", { name: "Branding assets" }))
      .toBeTruthy();
  });

  // The help text is the ONLY place an operator learns this switch's four
  // non-obvious limits. Each clause is pinned because each one, left out, sends
  // someone to the issue tracker convinced the feature is broken.
  it("states the scope, the propagation delay, and the fail-open behaviour", async () => {
    render(<ConfigForm page="general" />);
    await screen.findByRole("heading", { name: "Branding" });
    const help = await screen.findByText(/White-label this instance/);

    // WHAT it removes.
    expect(help.textContent).toMatch(/Powered by Vidra/);
    expect(help.textContent).toMatch(/downloads/);
    expect(help.textContent).toMatch(/PWA name/);

    // THE PUBLIC DOCUMENTS TOO: /version, the instance document and NodeInfo
    // stop describing the build. The help used to promise the opposite
    // ("Presentation only"), which is what made the switch cosmetic.
    expect(help.textContent).not.toMatch(/Presentation only/);
    expect(help.textContent).toMatch(/\/version, the instance document and NodeInfo/);
    expect(help.textContent).toMatch(/stop naming the software and its version/);

    // WHAT IT DOES NOT: admin pages keep saying what is running, and the names
    // of cookies and headers, and the served scripts, still carry the name —
    // an operator who needs more than a white label has to be told this is
    // not it.
    expect(help.textContent).toMatch(/admin pages still show what you are running/);
    expect(help.textContent).toMatch(/still recognisable to someone who reads the network traffic or those scripts/);

    // WHEN: not instantly — the public document is cached ~60s, and the admin's
    // own browser holds its copy until reloaded.
    expect(help.textContent).toMatch(/within about a minute/);
    expect(help.textContent).toMatch(/reload this browser/);

    // AND HOW IT FAILS: toward showing the name, never toward a blank brand slot.
    expect(help.textContent).toMatch(/cannot reach the API it falls back to showing/);
  });

  it("PATCHes only branding_hide_software_name when the toggle is flipped", async () => {
    render(<ConfigForm page="general" />);
    await screen.findByRole("heading", { name: "Branding" });
    fireEvent.click(await screen.findByRole("switch", { name: "Hide software name" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1));
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      branding_hide_software_name: true,
    });
  });
});

describe("inline video-card preview gate", () => {
  const previewDoc = {
    settings: [
      {
        key: "video_card_previews_enabled",
        type: "bool",
        value: false,
        default: false,
        overridden: false,
        page: "vod",
        section: "playback",
      },
      {
        key: "video_card_previews_default_enabled",
        type: "bool",
        value: false,
        default: false,
        overridden: false,
        page: "vod",
        section: "playback",
      },
    ],
  };

  beforeEach(() => {
    mocks.getInstanceSettings.mockResolvedValue(previewDoc);
    mocks.updateInstanceSettings.mockResolvedValue(previewDoc);
  });

  it("places availability and viewer-default switches under VOD Playback", async () => {
    render(<ConfigForm page="vod" />);

    expect(
      await screen.findByRole("heading", { name: "Playback" }),
    ).toBeTruthy();
    const availability = screen.getByRole("switch", {
      name: "Inline video-card previews",
    });
    expect(availability.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.queryByRole("switch", { name: "Enable previews by default" }),
    ).toBeNull();

    fireEvent.click(availability);
    const viewerDefault = await screen.findByRole("switch", {
      name: "Enable previews by default",
    });
    expect(viewerDefault.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      video_card_previews_enabled: true,
    });
  });

  it("lets the admin enable the inherited viewer default independently", async () => {
    mocks.getInstanceSettings.mockResolvedValue({
      settings: previewDoc.settings.map((row) =>
        row.key === "video_card_previews_enabled"
          ? { ...row, value: true }
          : row,
      ),
    });
    render(<ConfigForm page="vod" />);

    const viewerDefault = await screen.findByRole("switch", {
      name: "Enable previews by default",
    });
    fireEvent.click(viewerDefault);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      video_card_previews_default_enabled: true,
    });
  });
});

describe("transcoding ladder list control (config-parity W1/W10)", () => {
  const transcodingDoc = {
    settings: [
      {
        key: "transcoding_enabled",
        type: "bool",
        value: true,
        default: true,
        overridden: false,
        page: "vod",
        section: "transcoding",
      },
      {
        key: "transcoding_resolutions",
        type: "list",
        value: ["1080", "720"],
        default: ["1080", "720", "480", "360"],
        overridden: true,
        page: "vod",
        section: "transcoding",
      },
    ],
  };

  beforeEach(() => {
    mocks.getInstanceSettings.mockResolvedValue(transcodingDoc);
    mocks.updateInstanceSettings.mockResolvedValue(transcodingDoc);
  });

  it("renders the array value as removable rung chips (not a blanked text field)", async () => {
    render(<ConfigForm page="vod" />);
    const ladder = await screen.findByRole("group", {
      name: "Transcoding ladder",
    });
    // Each rung is a chip with a Remove control — proving the array survived.
    expect(
      within(ladder).getByRole("button", { name: "Remove 1080p" }),
    ).toBeTruthy();
    expect(
      within(ladder).getByRole("button", { name: "Remove 720p" }),
    ).toBeTruthy();
  });

  it("always renders selected resolution chips from largest to smallest", async () => {
    mocks.getInstanceSettings.mockResolvedValue({
      settings: [
        transcodingDoc.settings[0],
        {
          ...transcodingDoc.settings[1],
          // Reproduce an admin selecting the shipped defaults first and then
          // adding larger/smaller rungs later, as in the reported screenshot.
          value: ["1080", "720", "480", "360", "2160", "1440", "240", "144"],
        },
      ],
    });
    render(<ConfigForm page="vod" />);
    const ladder = await screen.findByRole("group", {
      name: "Transcoding ladder",
    });
    expect(
      within(ladder)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Remove 2160p",
      "Remove 1440p",
      "Remove 1080p",
      "Remove 720p",
      "Remove 480p",
      "Remove 360p",
      "Remove 240p",
      "Remove 144p",
    ]);
  });

  it("inserts a newly selected higher rung into canonical order before saving", async () => {
    render(<ConfigForm page="vod" />);
    const ladder = await screen.findByRole("group", {
      name: "Transcoding ladder",
    });
    fireEvent.click(screen.getByRole("button", { name: /2160p/ }));
    expect(
      within(ladder)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Remove 2160p", "Remove 1080p", "Remove 720p"]);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      transcoding_resolutions: ["2160", "1080", "720"],
    });
  });

  it("adds a rung via a suggestion chip and PATCHes a JSON array", async () => {
    render(<ConfigForm page="vod" />);
    await screen.findByRole("group", { name: "Transcoding ladder" });
    fireEvent.click(screen.getByRole("button", { name: /480p/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      transcoding_resolutions: ["1080", "720", "480"],
    });
  });

  it("adds a free-text rung and emits the array", async () => {
    render(<ConfigForm page="vod" />);
    await screen.findByRole("group", { name: "Transcoding ladder" });
    fireEvent.change(screen.getByLabelText("Add to Transcoding ladder"), {
      target: { value: "240" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
      transcoding_resolutions: ["1080", "720", "240"],
    });
  });

  it("ignores a duplicate add (no blank/duplicate rungs)", async () => {
    render(<ConfigForm page="vod" />);
    const ladder = await screen.findByRole("group", {
      name: "Transcoding ladder",
    });
    // "1080" is already selected: adding it again is a no-op (still one chip).
    fireEvent.change(screen.getByLabelText("Add to Transcoding ladder"), {
      target: { value: "1080" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(
      within(ladder).getAllByRole("button", { name: "Remove 1080p" }),
    ).toHaveLength(1);
    // Nothing changed → nothing to save.
    expect(screen.queryByText("1 unsaved change")).toBeNull();
  });

  it("blocks saving when the server rejects an emptied ladder", async () => {
    mocks.validateInstanceSettings.mockResolvedValue({
      fields: [
        {
          field: "transcoding_resolutions",
          message: "must enable at least one resolution",
        },
      ],
    });
    render(<ConfigForm page="vod" />);
    const ladder = await screen.findByRole("group", {
      name: "Transcoding ladder",
    });
    fireEvent.click(
      within(ladder).getByRole("button", { name: "Remove 1080p" }),
    );
    fireEvent.click(
      within(ladder).getByRole("button", { name: "Remove 720p" }),
    );
    fireEvent.focusOut(ladder);
    expect(
      await screen.findByText(/at least one resolution/, {}, { timeout: 2000 }),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Save changes",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

// The live contradiction signal for the delivery toggles (admin-parity audit):
// the view feeds the admin-only /admin/infrastructure snapshot into per-key
// wiring warns. The one non-negotiable: a warn must never disable the row —
// the state it flags is an ON switch wired to nothing, and the only remedy the
// page offers is flipping it back OFF.
describe("delivery wiring warnings (Advanced page)", () => {
  const deliveryDoc = {
    settings: [
      {
        key: "delivery_presign_enabled",
        type: "bool",
        value: true,
        default: false,
        overridden: true,
      },
      {
        key: "delivery_cdn_enabled",
        type: "bool",
        value: true,
        default: false,
        overridden: true,
      },
      {
        key: "qoe_collection_enabled",
        type: "bool",
        value: true,
        default: true,
        overridden: false,
      },
    ],
  };
  const unwiredInfra = {
    storage: { backend: "local" },
    features: [{ key: "cdn", enabled: true, configured: false }],
  };

  beforeEach(() => {
    mocks.getInstanceSettings.mockResolvedValue(deliveryDoc);
  });

  it("shows both warns on an unwired deploy and keeps the toggles flippable", async () => {
    mocks.getInfrastructure.mockResolvedValue(unwiredInfra);
    render(<ConfigForm page="advanced" />);

    expect(
      await screen.findByText(/not booted with DELIVERY_CDN_BASE_URL/),
    ).toBeTruthy();
    expect(
      screen.getByText(/storage backend is not S3/),
    ).toBeTruthy();

    // NON-DISABLING is the point: the on-but-inert switch must stay operable
    // so the operator can turn it back off — and the flip must save.
    const cdn = screen.getByRole("switch", {
      name: "CDN delivery",
    }) as HTMLButtonElement;
    expect(cdn.disabled).toBe(false);
    fireEvent.click(cdn);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({
        delivery_cdn_enabled: false,
      }),
    );
  });

  it("keeps IPFS delivery separate from pinning and switchable when unconfigured", async () => {
    mocks.getInstanceSettings.mockResolvedValue({ settings: [{
      key: "delivery_ipfs_enabled", type: "bool", value: true, default: false,
      overridden: true, page: "advanced", section: "delivery",
    }] });
    mocks.getInfrastructure.mockResolvedValue({ features: [{ key: "ipfs", enabled: true, configured: false }] });
    render(<ConfigForm page="advanced" />);
    const toggle = await screen.findByRole("switch", { name: "IPFS delivery" });
    expect(screen.getByText(/does not start or stop pinning/)).toBeTruthy();
    expect(await screen.findByText(/public IPFS mirror is not configured/)).toBeTruthy();
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.updateInstanceSettings).toHaveBeenCalledWith({ delivery_ipfs_enabled: false }));
  });

  it("shows no warn when the deploy backs both toggles", async () => {
    mocks.getInfrastructure.mockResolvedValue({
      storage: { backend: "s3" },
      features: [{ key: "cdn", enabled: true, configured: true }],
    });
    render(<ConfigForm page="advanced" />);
    await screen.findByRole("switch", { name: "CDN delivery" });
    await waitFor(() =>
      expect(mocks.getInfrastructure).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText(/currently does nothing/)).toBeNull();
  });

  it("degrades to no warn when the infrastructure fetch fails", async () => {
    // beforeEach default: getInfrastructure rejects.
    render(<ConfigForm page="advanced" />);
    const cdn = (await screen.findByRole("switch", {
      name: "CDN delivery",
    })) as HTMLButtonElement;
    expect(screen.queryByText(/currently does nothing/)).toBeNull();
    expect(cdn.disabled).toBe(false);
  });

  it("does not spend the admin fetch on a page with no wiring checks", async () => {
    // General carries no `warn` key. (VOD used to qualify; it now carries the
    // transcription wiring check, so it is no longer the example of a page
    // that skips the fetch — pageHasWiringChecks derives this from META.)
    mocks.getInstanceSettings.mockResolvedValue(doc);
    render(<ConfigForm page="general" />);
    await screen.findByLabelText("Name");
    expect(mocks.getInfrastructure).not.toHaveBeenCalled();
  });
});

// A17 / ADM-03: the two capabilities whose dependency is a boot-only deployment
// fact. Same non-disabling contract as the delivery toggles — an operator who
// turned live on before wiring the ingest plane has to be able to turn it back
// off — so these assert the note AND that the switch stays operable.
describe("missing-dependency warnings for live and transcription", () => {
  const liveDoc = {
    settings: [
      {
        key: "live_enabled",
        type: "bool",
        value: true,
        default: false,
        overridden: true,
      },
    ],
  };
  const transcriptionDoc = {
    settings: [
      {
        key: "transcription_enabled",
        type: "bool",
        value: true,
        default: false,
        overridden: true,
      },
    ],
  };

  it("tells the admin the live ingest plane is missing, without locking the row", async () => {
    mocks.getInstanceSettings.mockResolvedValue(liveDoc);
    mocks.getInfrastructure.mockResolvedValue({
      features: [{ key: "live", enabled: true, configured: false }],
    });
    render(<ConfigForm page="live" />);

    expect(
      await screen.findByText(/LIVE_RTMP_URL and LIVE_HLS_ROOT/),
    ).toBeTruthy();
    const live = screen.getByRole("switch", {
      name: "Live streaming",
    }) as HTMLButtonElement;
    expect(live.disabled).toBe(false);
  });

  it("stays quiet once the ingest plane is wired", async () => {
    mocks.getInstanceSettings.mockResolvedValue(liveDoc);
    mocks.getInfrastructure.mockResolvedValue({
      features: [{ key: "live", enabled: true, configured: true }],
    });
    render(<ConfigForm page="live" />);
    await screen.findByRole("switch", { name: "Live streaming" });
    await waitFor(() =>
      expect(mocks.getInfrastructure).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText(/LIVE_RTMP_URL/)).toBeNull();
  });

  it("tells the admin no transcription backend is wired", async () => {
    mocks.getInstanceSettings.mockResolvedValue(transcriptionDoc);
    mocks.getInfrastructure.mockResolvedValue({
      features: [{ key: "captions", enabled: false, configured: false }],
    });
    render(<ConfigForm page="vod" />);

    expect(
      await screen.findByText(/no transcription backend wired/),
    ).toBeTruthy();
    const toggle = screen.getByRole("switch", {
      name: "Automatic transcription",
    }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
  });

  it("degrades to no warn when the infrastructure fetch fails", async () => {
    // beforeEach default: getInfrastructure rejects.
    mocks.getInstanceSettings.mockResolvedValue(liveDoc);
    render(<ConfigForm page="live" />);
    await screen.findByRole("switch", { name: "Live streaming" });
    expect(screen.queryByText(/LIVE_RTMP_URL/)).toBeNull();
  });
});
