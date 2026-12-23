// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { analyticsPage, sendVastMetric, syncGoogleAnalytics } from "./google-analytics";

function commands() {
  return (window.dataLayer ?? []).map((entry) => Array.from(entry as ArrayLike<unknown>));
}
function views() { return commands().filter((entry) => entry[0] === "event"); }
beforeEach(() => {
  history.replaceState(null, "", "/");
  syncGoogleAnalytics(null, "/", "nonce");
  document.querySelectorAll("script[data-vidra-analytics]").forEach((script) => script.remove());
  window.dataLayer = [];
});

describe("analytics page privacy", () => {
  it("maps public routes to static categories, dropping identifiers", () => {
    expect(analyticsPage("/videos/secret-id")).toBe("/videos");
    expect(analyticsPage("/v/abcdefghijk")).toBe("/videos");
    expect(analyticsPage("/v/abcdefghijk/edit")).toBeNull();
    expect(analyticsPage("/v/abcdefghijk?secret")).toBeNull();
    expect(analyticsPage("/channels/private-handle")).toBe("/channels");
    expect(analyticsPage("/search")).toBe("/search");
    expect(analyticsPage("/")).toBe("/");
    expect(analyticsPage("/about/instance/home")).toBe("/about");
    expect(analyticsPage("/about/vidra")).toBe("/about");
  });
  it.each(["/messages/secret", "/admin", "/settings", "/login", "/embed/video", "/studio", "/unknown", "/videos/id/edit", "/search?token=secret"])("excludes %s", (path) => {
    expect(analyticsPage(path)).toBeNull();
  });
});

describe("VAST metrics", () => {
  it("queues a sanitized event while the tag is loading, then continues after load", () => {
    history.replaceState(null, "", "/v/abcdefghijk?secret#fragment");
    syncGoogleAnalytics("G-VAST123", location.pathname, "nonce");
    sendVastMetric("pre", "request");
    const safe = { send_to: "G-VAST123", page_location: `${location.origin}/videos`, page_title: "Videos", page_referrer: "" };
    expect(views()).toEqual([["event", "vast_pre_request", safe]]);
    document.querySelector("script[data-vidra-analytics]")!.dispatchEvent(new Event("load"));
    sendVastMetric("mid", "ten_seconds");
    sendVastMetric("post", "complete");
    expect(views().slice(1)).toEqual([
      ["event", "page_view", safe],
      ["event", "vast_mid_ten_seconds", safe],
      ["event", "vast_post_complete", safe],
    ]);
    expect(JSON.stringify(commands())).not.toMatch(/abcdefghijk|secret|fragment/);
  });

  it("allows fixed response diagnostics and excludes dynamic values", () => {
    history.replaceState(null, "", "/videos/one");
    syncGoogleAnalytics("G-VAST321", location.pathname, "nonce");
    for (const stage of ["tag_http_4xx", "xml_malformed", "no_compatible_media", "tag_http_403", "tag_fetch_failed:private"]) {
      sendVastMetric("pre", stage);
    }
    expect(views().map(row => row[1])).toEqual(["vast_pre_tag_http_4xx", "vast_pre_xml_malformed", "vast_pre_no_compatible_media"]);
  });

  it("requires consent and an active, enabled tag, including after revocation", () => {
    history.replaceState(null, "", "/videos/one");
    sendVastMetric("pre", "request");
    expect(commands()).toEqual([]);
    syncGoogleAnalytics("G-VAST456", location.pathname, "nonce");
    sendVastMetric("mid", "opportunity");
    window["ga-disable-G-VAST456"] = true;
    sendVastMetric("pre", "request");
    syncGoogleAnalytics(null, location.pathname, "nonce");
    sendVastMetric("post", "complete");
    expect(views().map((row) => row[1])).toEqual(["vast_mid_opportunity"]);
  });

  it("drops arbitrary names, stale visits, embeds and non-video pages", () => {
    history.replaceState(null, "", "/videos/one");
    syncGoogleAnalytics("G-VAST789", location.pathname, "nonce");
    sendVastMetric("pre", "request_secret");
    sendVastMetric("secret" as "pre", "request");
    history.replaceState(null, "", "/videos/two");
    sendVastMetric("pre", "request");
    for (const path of ["/embed/example", "/about"]) {
      history.replaceState(null, "", path);
      syncGoogleAnalytics("G-VAST789", path, "nonce");
      sendVastMetric("pre", "request");
    }
    expect(views()).toEqual([]);
  });
});

describe("GA4 transport", () => {
  it("loads nothing when disabled, invalid or private", () => {
    for (const id of [null, "G-X<script>", "UA-123"]) syncGoogleAnalytics(id, "/", "nonce");
    syncGoogleAnalytics("G-TEST1234", "/messages/private", "nonce");
    expect(document.querySelector("script[data-vidra-analytics]")).toBeNull();
    expect(views()).toEqual([]);
  });
  it("loads one nonced tag and sends only the latest sanitized view after load", () => {
    syncGoogleAnalytics("G-TEST1234", "/videos/one", "nonce");
    syncGoogleAnalytics("G-TEST1234", "/videos/two", "nonce");
    expect(views()).toEqual([]);
    const script = document.querySelector<HTMLScriptElement>("script[data-vidra-analytics]")!;
    expect(script.nonce).toBe("nonce");
    expect(script.referrerPolicy).toBe("no-referrer");
    script.dispatchEvent(new Event("load"));
    expect(views()).toEqual([["event", "page_view", { send_to: "G-TEST1234", page_location: `${location.origin}/videos`, page_title: "Videos", page_referrer: "" }]]);
    syncGoogleAnalytics("G-TEST1234", "/videos/two", "nonce");
    expect(views()).toHaveLength(1);
    syncGoogleAnalytics("G-TEST1234", "/videos/three", "nonce");
    expect(views()).toHaveLength(2);
    expect(document.querySelectorAll("script[data-vidra-analytics]")).toHaveLength(1);
    expect(commands()).toContainEqual(["config", "G-TEST1234", expect.objectContaining({ send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false })]);
  });
  it("cancels a pending visit on withdrawal and resumes after a private route", () => {
    syncGoogleAnalytics("G-OTHER123", "/", "nonce");
    const script = document.querySelector("script[data-vidra-analytics]")!;
    syncGoogleAnalytics(null, "/", "nonce");
    script.dispatchEvent(new Event("load"));
    expect(views()).toEqual([]);
    expect(window["ga-disable-G-OTHER123"]).toBe(true);
    syncGoogleAnalytics("G-OTHER123", "/", "nonce");
    syncGoogleAnalytics("G-OTHER123", "/messages/secret", "nonce");
    syncGoogleAnalytics("G-OTHER123", "/", "nonce");
    expect(views()).toHaveLength(2);
    expect(JSON.stringify(commands())).not.toContain("secret");
  });
  it("ignores stale ID callbacks and tolerates a blocked tag", () => {
    syncGoogleAnalytics("G-OLD1234", "/", "nonce");
    const old = document.querySelector("script[data-vidra-analytics='G-OLD1234']")!;
    syncGoogleAnalytics("G-NEW1234", "/search", "nonce");
    expect(commands().filter((entry) => entry[0] === "consent").slice(-1)).toEqual([["consent", "update", { analytics_storage: "granted" }]]);
    old.dispatchEvent(new Event("load"));
    expect(views()).toEqual([]);
    const current = document.querySelector("script[data-vidra-analytics='G-NEW1234']")!;
    expect(() => current.dispatchEvent(new Event("error"))).not.toThrow();
    expect(window["ga-disable-G-OLD1234"]).toBe(true);
    expect(views()).toEqual([]);
  });
});

it("allows bounded content return stages on watch pages", () => {
  history.replaceState(null, "", "/videos/one");
  syncGoogleAnalytics("G-PLAY123", location.pathname, "nonce");
  for (const stage of ["handoff", "frame_5s", "retry_manual", "recovered_manual", "resume_unsafe"]) {
    sendVastMetric("pre", stage);
  }
  expect(views().map(row => row[1])).toEqual([
    "vast_pre_handoff", "vast_pre_frame_5s", "vast_pre_retry_manual", "vast_pre_recovered_manual",
  ]);
});
