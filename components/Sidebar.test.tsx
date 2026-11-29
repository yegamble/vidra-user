// @vitest-environment jsdom
//
// Sidebar placements. The rail has ONE panel and two placements: the in-flow
// glass rail (the default) and, while a page asks for an immersive shell
// (theater mode on the watch page), an overlay DRAWER that is closed by default.
// The drawer is the only reason the rail may disappear on a page that has one,
// so the closed-immersive case is asserted explicitly: a viewer in theater must
// not be left with navigation they cannot reach.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const pathname = vi.hoisted(() => ({ value: "/videos/v1" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.value }));

vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ user: null }) }));
vi.mock("@/lib/messaging/availability", () => ({ useMessagingAvailable: () => true }));
vi.mock("@/components/SidebarFollowing", () => ({ SidebarFollowing: () => null }));

import { I18nProvider } from "./I18nProvider";
import { Sidebar } from "./Sidebar";
import {
  SIDEBAR_ID,
  readDrawerOpen,
  setCollapsed,
  setDrawerOpen,
  setImmersive,
} from "@/lib/sidebar-state";

beforeEach(() => {
  pathname.value = "/videos/v1";
});

afterEach(() => {
  cleanup();
  act(() => {
    setImmersive(false);
    setDrawerOpen(false);
    setCollapsed(false);
  });
  window.localStorage.clear();
});

describe("Sidebar — in-flow rail (the default placement)", () => {
  it("renders the primary nav with the shell id the Menu button controls", () => {
    render(<Sidebar />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.id).toBe(SIDEBAR_ID);
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
    // No overlay furniture in the default placement.
    expect(document.querySelector("[data-testid='sidebar-scrim']")).toBeNull();
  });

  it("follows the header's shared collapse state without a redundant rail control", () => {
    const { unmount } = render(<Sidebar />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.className).toContain("w-56");
    expect(screen.queryByRole("button", { name: /(?:Collapse|Expand) sidebar/ })).toBeNull();
    act(() => setCollapsed(true));
    expect(nav.className).toContain("w-16");
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /(?:Collapse|Expand) sidebar/ })).toBeNull();
    unmount();
    render(<Sidebar />);
    expect(screen.getByRole("navigation", { name: "Primary" }).className).toContain("w-16");
  });
});

describe("Sidebar — immersive (theater) placement", () => {
  it("renders nothing while the drawer is closed", () => {
    render(<Sidebar />);
    act(() => setImmersive(true));
    expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull();
    expect(document.querySelector("[data-testid='sidebar-scrim']")).toBeNull();
  });

  it("renders the same panel as a drawer over a scrim when opened", () => {
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.id).toBe(SIDEBAR_ID);
    // The same link list — not a forked one.
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Studio" })).toBeTruthy();
    expect(document.querySelector("[data-testid='sidebar-scrim']")).not.toBeNull();
  });

  it("is a real dialog, not just a modal-shaped panel", () => {
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    const dialog = screen.getByRole("dialog", { name: "Primary navigation" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(screen.getByRole("navigation", { name: "Primary" }))).toBe(true);
  });

  it("makes the page underneath inert while open, and reachable again after", () => {
    const main = document.createElement("div");
    main.id = "main-content";
    document.body.appendChild(main);
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    expect(main.hasAttribute("inert")).toBe(true);
    act(() => setDrawerOpen(false));
    expect(main.hasAttribute("inert")).toBe(false);
    main.remove();
  });

  it("keeps the drawer free of a redundant collapse control", () => {
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    // The drawer stays full width; Menu, Escape and the scrim close it.
    expect(screen.queryByRole("button", { name: "Collapse sidebar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand sidebar" })).toBeNull();
  });

  it("uses the opaque material in the drawer (the band behind it is black)", () => {
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.className).toContain("glass-chrome-solid");
    // The in-flow rail keeps the translucent material.
    act(() => setDrawerOpen(false));
    act(() => setImmersive(false));
    expect(screen.getByRole("navigation", { name: "Primary" }).className).not.toContain(
      "glass-chrome-solid",
    );
  });

  it("moves focus to the first link on open", () => {
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Home" }));
  });

  it("closes on a scrim click and returns focus to the header Menu button", () => {
    const opener = document.createElement("button");
    opener.setAttribute("data-sidebar-menu-button", "");
    document.body.appendChild(opener);
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    const scrim = document.querySelector("[data-testid='sidebar-scrim']")!;
    act(() => void fireEvent.click(scrim));
    expect(readDrawerOpen()).toBe(false);
    expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("closes on Escape", () => {
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    act(() => void fireEvent.keyDown(document, { key: "Escape" }));
    expect(readDrawerOpen()).toBe(false);
  });

  it("closes when the route changes", () => {
    const { rerender } = render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    expect(readDrawerOpen()).toBe(true);
    pathname.value = "/trending";
    act(() => rerender(<Sidebar />));
    expect(readDrawerOpen()).toBe(false);
  });

  it("stays absent on a standalone route even when the drawer flag is set", () => {
    pathname.value = "/login";
    render(<Sidebar />);
    act(() => {
      setImmersive(true);
      setDrawerOpen(true);
    });
    expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull();
  });
});

// The operator's site pages (privacy, compliance notices…) used to live only in
// a row under the page content, which an infinite list keeps pushing away. The
// menu carries them whenever it shows labels; the icon rail shows none.
describe("Sidebar — site information", () => {
  const pages = [
    { slug: "privacy", title: "Privacy Policy", menu_label: "" },
    { slug: "compliance", title: "Compliance Notice", menu_label: "2257 Compliance" },
  ];

  function siteLinks() {
    const list = screen.getByRole("list", { name: "Site information" });
    return within(list)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]);
  }

  it("lists the links under About, in server order, while the rail is expanded", () => {
    render(<Sidebar sitePages={pages} />);
    expect(siteLinks()).toEqual([
      ["Code of Conduct", "/about/instance/moderation"],
      ["Privacy Policy", "/p/privacy"],
      ["2257 Compliance", "/p/compliance"],
    ]);
    // Inside the primary navigation, after the About link.
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const links = within(nav).getAllByRole("link").map((link) => link.textContent);
    expect(links.indexOf("Code of Conduct")).toBeGreaterThan(links.indexOf("About"));
    // The hook app/globals.css keys on to hide the row under the page.
    expect(screen.getByRole("list", { name: "Site information" }).hasAttribute("data-rail-site-links")).toBe(true);
  });

  it("keeps About and the links inside the scrolling part of the menu", () => {
    render(<Sidebar sitePages={pages} />);
    // A foot pinned outside the scroller squeezes the menu on a short viewport
    // until neither it nor the links can be reached.
    const scroller = screen.getByRole("link", { name: "Home" }).closest(".overflow-y-auto");
    expect(scroller).not.toBeNull();
    expect(scroller?.contains(screen.getByRole("link", { name: "About" }))).toBe(true);
    expect(scroller?.contains(screen.getByRole("list", { name: "Site information" }))).toBe(true);
  });

  it("leaves them off the collapsed icon rail", () => {
    render(<Sidebar sitePages={pages} />);
    act(() => setCollapsed(true));
    expect(screen.queryByRole("list", { name: "Site information" })).toBeNull();
  });

  it("carries them in the theater drawer, which always shows labels", () => {
    render(<Sidebar sitePages={pages} />);
    act(() => {
      setCollapsed(true);
      setImmersive(true);
      setDrawerOpen(true);
    });
    expect(siteLinks()).toHaveLength(3);
  });

  it("adds nothing when the operator has published no pages", () => {
    render(<Sidebar sitePages={[]} />);
    expect(screen.queryByRole("list", { name: "Site information" })).toBeNull();
  });
});

describe("Sidebar — i18n", () => {
  it("renders destination labels from the active catalog, en for a missing key", () => {
    pathname.value = "/videos/v1";
    render(
      <I18nProvider locale="fr" messages={{ "nav.home": "Accueil", "nav.primary": "Principale" }}>
        <Sidebar />
      </I18nProvider>,
    );
    const nav = screen.getByRole("navigation", { name: "Principale" });
    expect(nav.textContent).toContain("Accueil");
    expect(nav.textContent).toContain("Trending");
  });
});
