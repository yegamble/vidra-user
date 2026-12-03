import Link from "next/link";
import type { components } from "@/lib/api/generated";

export type SitePageEntry = Pick<components["schemas"]["SitePageSummary"], "slug" | "title" | "menu_label">;

/** The destinations themselves: one list, so the two placements cannot drift. */
export function sitePageLinks(pages: SitePageEntry[]): { href: string; label: string }[] {
  return [
    { href: "/about/instance/moderation", label: "Code of Conduct" },
    ...pages.map((page) => ({ href: `/p/${page.slug}`, label: page.menu_label || page.title })),
  ];
}

// SitePageMenu is the row under the page content. The expanded Sidebar lists the
// same links from `sm` up, where an infinite list cannot push them away, and
// app/globals.css hides this row while that copy is in the document. Everywhere
// else it stays: phones (no sidebar at any width), the collapsed icon rail,
// theater mode, and the routes that render no sidebar at all.
export function SitePageMenu({ pages }: { pages: SitePageEntry[] }) {
  if (!pages.length) return null;
  const linkStyle = "focus-ring inline-flex min-h-11 items-center break-words rounded-sm text-sm text-fg-muted hover:text-fg hover:underline";
  return (
    <nav
      aria-label="Site information"
      data-site-page-row=""
      className="mx-4 mt-6 flex flex-wrap items-center gap-x-5 border-t border-border-subtle py-2 sm:mx-6 lg:mx-8"
    >
      {sitePageLinks(pages).map((link) => (
        <Link key={link.href} href={link.href} className={linkStyle}>
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
