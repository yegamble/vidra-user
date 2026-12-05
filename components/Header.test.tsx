// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const pathname = vi.hoisted(() => ({ value: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname.value,
}));

// The header's satellite widgets have their own suites and need auth/toast
// providers; this suite covers the W4 branding: logo slots + hide-name.
const session = vi.hoisted(() => ({ role: undefined as string | undefined }));
vi.mock("@/components/auth/AuthProvider", () => ({
  useOptionalSession: () => ({ user: session.role ? { id: "u1", role: session.role } : null }),
}));
vi.mock("@/components/auth/AccountMenu", () => ({ AccountMenu: () => null }));
vi.mock("@/components/NotificationsBell", () => ({ NotificationsBell: () => <span data-testid="bell" /> }));
vi.mock("@/components/SearchAutocomplete", () => ({
  SearchAutocomplete: () => null,
  SearchAutocompleteFallback: () => null,
}));

import { Header } from "./Header";
import { I18nProvider } from "./I18nProvider";
import type { InstanceConfigSnapshot } from "@/lib/instance-config.server";
import {
  SIDEBAR_ID,
  readCollapsed,
  readDrawerOpen,
  setCollapsed,
  setImmersive,
} from "@/lib/sidebar-state";

const API = "http://localhost:8080";

function snapshot(branding: Record<string, unknown>, name = "ExampleTube"): InstanceConfigSnapshot {
  return { name, branding } as InstanceConfigSnapshot;
}

const set = (url: string) => ({ url, is_fallback: false });
const unset = { url: "", is_fallback: true };

afterEach(() => {
  cleanup();
  pathname.value = "/";
  session.role = undefined;
  act(() => {
    setImmersive(false);
    setCollapsed(false);
  });
  window.localStorage.clear();
});

describe("Header branding", () => {
  it("renders the hardcoded wordmark with no snapshot (backend unreachable)", () => {
    render(<Header />);
    expect(screen.getByRole("link", { name: "Vidra" })).toBeTruthy();
    expect(document.querySelector(".protocol-ribbon")).not.toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("renders the instance name from the snapshot while no logo is set", () => {
    render(<Header instance={snapshot({ logos: { header_wide: unset } })} />);
    expect(screen.getByRole("link", { name: "ExampleTube" })).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("renders a set wide logo beside the name, resolved against the API origin", () => {
    render(
      <Header
        instance={snapshot({ logos: { header_wide: set("/api/v1/instance/logo/header-wide") } })}
      />,
    );
    expect(screen.getByText("ExampleTube")).toBeTruthy();
    // One logo serves both breakpoints when only one slot is set (decorative
    // alt: the link's accessible name stays the visible instance name).
    const imgs = document.querySelectorAll("img");
    expect(imgs.length).toBe(1);
    expect(document.querySelector("source")).toBeNull();
    expect(imgs[0].getAttribute("src")).toBe(`${API}/api/v1/instance/logo/header-wide`);
    expect(imgs[0].getAttribute("alt")).toBe("");
    expect(imgs[0].getAttribute("decoding")).toBe("async");
    expect(imgs[0].getAttribute("fetchpriority")).toBe("high");
  });

  it("uses the uploaded instance avatar in the navbar when no header logo is set", () => {
    render(<Header instance={snapshot({ avatar: set("/api/v1/instance/avatar"), logos: {} })} />);
    const imgs = Array.from(document.querySelectorAll("img"));
    expect(imgs.length).toBe(1);
    expect(document.querySelector("source")).toBeNull();
    expect(imgs[0].getAttribute("src")).toBe(`${API}/api/v1/instance/avatar`);
  });

  it("uses header_square as the compact mark and header_wide for sm+ when both are set", () => {
    render(
      <Header
        instance={snapshot({
          logos: {
            header_wide: set("/api/v1/instance/logo/header-wide"),
            header_square: set("/api/v1/instance/logo/header-square"),
          },
        })}
      />,
    );
    // One <picture>: the browser fetches only the file it will show. The
    // square file is the fallback img (phones); the wide file is the source for
    // the same sm (640px) breakpoint the old hidden/sm:block classes used.
    const imgs = Array.from(document.querySelectorAll("img"));
    expect(imgs.length).toBe(1);
    expect(imgs[0].getAttribute("src")).toBe(`${API}/api/v1/instance/logo/header-square`);
    expect(imgs[0].getAttribute("decoding")).toBe("async");
    expect(imgs[0].getAttribute("fetchpriority")).toBe("high");
    expect(imgs[0].parentElement?.tagName).toBe("PICTURE");
    const sources = document.querySelectorAll("source");
    expect(sources.length).toBe(1);
    expect(sources[0].getAttribute("srcset")).toBe(`${API}/api/v1/instance/logo/header-wide`);
    expect(sources[0].getAttribute("media")).toBe("(min-width: 40rem)");
  });

  it("hide_instance_name drops the text only when a logo exists (alt carries the name)", () => {
    render(
      <Header
        instance={snapshot({
          hide_instance_name: true,
          logos: { header_wide: set("/api/v1/instance/logo/header-wide") },
        })}
      />,
    );
    expect(screen.queryByText("ExampleTube")).toBeNull();
    const imgs = Array.from(document.querySelectorAll("img"));
    expect(imgs.length).toBe(1);
    expect(imgs[0].getAttribute("alt")).toBe("ExampleTube");
  });

  it("never renders an empty header: hide_instance_name without a logo keeps the name", () => {
    render(<Header instance={snapshot({ hide_instance_name: true, logos: {} })} />);
    expect(screen.getByRole("link", { name: "ExampleTube" })).toBeTruthy();
  });

  // White-label (branding.hide_software_name): the wordmark's LAST fallback is
  // the software's own name, so the header is the one place a named-nothing
  // instance leaks it. The header must still never be empty.
  it("keeps the software wordmark when the software name is not hidden", () => {
    render(<Header instance={snapshot({ hide_software_name: false }, "")} />);
    expect(screen.getByRole("link", { name: "Vidra" })).toBeTruthy();
    expect(document.querySelector(".protocol-ribbon")).not.toBeNull();
  });

  it("falls back to a neutral home label when hidden and the instance has no name", () => {
    render(<Header instance={snapshot({ hide_software_name: true }, "")} />);
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
    expect(screen.queryByText("Vidra")).toBeNull();
    expect(document.body.textContent).not.toMatch(/vidra/i);
  });

  it("still prefers the instance's own name when hidden", () => {
    render(<Header instance={snapshot({ hide_software_name: true })} />);
    expect(screen.getByRole("link", { name: "ExampleTube" })).toBeTruthy();
    expect(document.querySelector(".protocol-ribbon")).toBeNull();
  });

  it("stays hidden on standalone routes", () => {
    pathname.value = "/embed/v1";
    const { container } = render(<Header instance={snapshot({})} />);
    expect(container.querySelector("header")).toBeNull();
  });
});

// The header Menu button is the shell's sidebar control (design-system.md: the
// desktop/tablet rail is toggled from the header; phones keep the BottomTabBar
// and no hamburger). It drives lib/sidebar-state directly as the rail's sole
// collapse control, and in an IMMERSIVE shell (theater) it
// opens the rail as an overlay drawer instead of un-collapsing it.
describe("Header Menu button", () => {
  it("renders left of the brand, labelled and wired to the sidebar", () => {
    render(<Header />);
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu.getAttribute("aria-controls")).toBe(SIDEBAR_ID);
    // Desktop/tablet only — phones keep the bottom tab bar.
    expect(menu.className).toContain("sm:inline-flex");
    expect(menu.className).toContain("hidden");
    const brand = screen.getByRole("link", { name: "Vidra" });
    expect(menu.compareDocumentPosition(brand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("toggles the shared collapse store and mirrors it in aria-expanded", () => {
    render(<Header />);
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    act(() => void fireEvent.click(menu));
    expect(readCollapsed()).toBe(true);
    expect(screen.getByRole("button", { name: "Menu" }).getAttribute("aria-expanded")).toBe("false");
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Menu" })));
    expect(readCollapsed()).toBe(false);
  });

  it("reflects changes to the shared collapse preference", () => {
    render(<Header />);
    act(() => setCollapsed(true));
    expect(screen.getByRole("button", { name: "Menu" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the drawer instead of un-collapsing while the shell is immersive", () => {
    render(<Header />);
    act(() => setImmersive(true));
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    act(() => void fireEvent.click(menu));
    expect(readDrawerOpen()).toBe(true);
    expect(readCollapsed()).toBe(false); // the persisted preference is untouched
    expect(screen.getByRole("button", { name: "Menu" }).getAttribute("aria-expanded")).toBe("true");
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Menu" })));
    expect(readDrawerOpen()).toBe(false);
  });

  it("is absent on the admin console, where the console rail replaces the sidebar", () => {
    pathname.value = "/admin/users";
    session.role = "admin";
    render(<Header />);
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
  });

  it("stays for a non-admin on /admin, who still has the app sidebar", () => {
    pathname.value = "/admin";
    session.role = "moderator";
    render(<Header />);
    expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
  });

  it("is absent on standalone routes (no shell to toggle)", () => {
    pathname.value = "/login";
    render(<Header />);
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
  });
});

describe("Header i18n", () => {
  it("keeps the English Create menu and Menu label by default", () => {
    pathname.value = "/";
    render(<Header />);
    expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("menuitem", { name: "Upload video" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "New channel" })).toBeTruthy();
  });

  it("renders the provided catalog, en for a missing key", () => {
    pathname.value = "/";
    render(
      <I18nProvider locale="fr" messages={{ "header.menu": "Menu principal", "header.newChannel": "Nouvelle chaîne" }}>
        <Header />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "Menu principal" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("menuitem", { name: "Nouvelle chaîne" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Upload video" })).toBeTruthy();
  });
});

// Phone declutter: the phone header was taller (64px) with a bigger wordmark
// than desktop, and its bell repeated the unread count the bottom bar's Inbox
// tab already carries (same fetchUnreadNotificationCount, and Inbox opens
// /notifications). Phones now get the desktop masthead and no header bell.
describe("Header phone sizing", () => {
  it("uses the desktop 56px row and text-xl wordmark at every width", () => {
    render(<Header />);
    const row = document.querySelector("header > div") as HTMLElement;
    expect(row.className).toContain("h-14");
    expect(row.className).not.toMatch(/(^|\s)h-16(\s|$)/);
    const wordmark = screen.getByRole("link", { name: "Vidra" }).firstElementChild as HTMLElement;
    expect(wordmark.className).toContain("text-xl");
    expect(wordmark.className).not.toContain("text-2xl");
  });

  it("hides the bell below sm without adding a flex item on desktop", () => {
    render(<Header />);
    const wrapper = screen.getByTestId("bell").parentElement as HTMLElement;
    expect(wrapper.className).toBe("hidden sm:contents");
  });
});
