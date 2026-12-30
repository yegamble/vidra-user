// @vitest-environment jsdom
import { render, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Notification } from "@/lib/api";

import { TYPE_LABELS } from "./NotificationPrefsView";
import { useT } from "./I18nProvider";
import { NotificationTypeIcon, describeNotification as describeFor } from "./NotificationsView";

// describeNotification takes the translator (it is a plain function, so it
// cannot call useT); the provider-less default context is the en catalog.
const describeNotification = (n: Notification) => describeFor(n, renderHook(() => useT()).result.current);

function notif(overrides: Partial<Notification>): Notification {
  return {
    id: "n-1",
    type: "follow",
    read: false,
    created_at: "2026-08-09T12:00:00Z",
    ...overrides,
  } as Notification;
}

describe("describeNotification", () => {
  // report_message has two audiences. The reporter is told by "a moderator" —
  // the server never names who — and staff are told which reporter wrote,
  // linked to the queue where the thread lives. Neither carries the body.
  it("renders report_message for the reporter without naming the moderator", () => {
    const { lead, rest } = describeNotification(
      notif({ type: "report_message", report_id: "r-1", report_target_type: "remote_video" }),
    );
    expect(lead).toBe("A moderator");
    expect(rest).toBe(" sent you a message about your remote video report");
  });

  it("links the reporter's report notifications to that report's page", () => {
    for (const type of ["report_message", "report_resolved"] as const) {
      const { href } = describeNotification(notif({ type, report_id: "r-1", report_status: "accepted" }));
      expect(href).toBe("/settings/reports/r-1");
    }
  });

  it("renders report_message for staff as the reporter writing, linking to that report", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "report_message",
        actor: { username: "bob", display_name: "" },
        report_id: "r-1",
        report_target_type: "video",
      }),
    );
    expect(lead).toBe("bob");
    expect(rest).toBe(" sent a message about their video report");
    expect(href).toBe("/moderation/reports/r-1");
  });

  it("renders new_report as the reporter filing a report, linking to that report", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "new_report",
        actor: { username: "bob", display_name: "" },
        report_id: "r-1",
        report_status: "open",
        report_target_type: "video",
      }),
    );
    expect(lead).toBe("bob");
    expect(rest).toContain("reported a video");
    expect(href).toBe("/moderation/reports/r-1");
  });

  // The regression this slice exists for: a reply used to notify only the
  // video's owner, so the person being answered saw nothing. Rendering it as a
  // plain "commented on" would reintroduce the same confusion in the UI — the
  // copy has to say it was a reply to YOUR comment and name who wrote it.
  it("renders comment_reply as an answer to your comment, naming the replier", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "comment_reply",
        actor: { username: "cara", display_name: "Cara" },
        video_id: "v-1",
        video_title: "Clip",
        comment_id: "c-2",
      }),
    );
    expect(lead).toBe("Cara");
    expect(rest).toContain("replied to your comment");
    expect(rest).toContain("Clip");
    expect(rest).not.toContain("commented on your video");
    expect(href).toBe("/videos/v-1");
  });

  it("renders comment_mention as being mentioned, linking to the video", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "comment_mention",
        actor: { username: "cara", display_name: "Cara" },
        video_id: "v-1",
        video_title: "Clip",
        comment_id: "c-2",
      }),
    );
    expect(lead).toBe("Cara");
    expect(rest).toContain("mentioned you");
    expect(rest).toContain("Clip");
    expect(href).toBe("/videos/v-1");
  });

  it("names a mention from another instance (no actor) without a person", () => {
    const { lead, rest } = describeNotification(notif({ type: "comment_mention", video_id: "v-1" }));
    expect(lead).toBe("Someone");
    expect(rest).toContain("mentioned you");
  });

  it("still renders comment as a comment on YOUR video, distinct from a reply", () => {
    const comment = describeNotification(
      notif({ type: "comment", actor: { username: "bob", display_name: "" }, video_id: "v-1", video_title: "Clip" }),
    );
    const reply = describeNotification(
      notif({ type: "comment_reply", actor: { username: "bob", display_name: "" }, video_id: "v-1", video_title: "Clip" }),
    );
    expect(comment.rest).toContain("commented on");
    expect(reply.rest).not.toBe(comment.rest);
  });

  it("renders new_video as the channel publishing, linking to the video", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "new_video",
        actor: { username: "ada", display_name: "Ada" },
        channel_handle: "ada",
        channel_display_name: "Ada's Channel",
        video_id: "v-1",
        video_title: "Clip",
      }),
    );
    expect(lead).toBe("Ada's Channel");
    expect(rest).toContain("Clip");
    expect(rest).not.toContain("started following");
    expect(href).toBe("/videos/v-1");
  });

  // The reject route has always collected a reason and, until migration 0130,
  // dropped it — so this copy used to say the reason is "never exposed by the
  // contract". It is now the creator's only explanation of why their upload was
  // refused, and a notification that omits it wastes the only thing the
  // moderator was asked to write.
  it("renders video_rejected with the moderator's note when there is one", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "video_rejected",
        video_id: "v-1",
        video_title: "Clip",
        moderation_note: "Music you do not hold the rights to.",
      }),
    );
    expect(lead).toBe("A moderator");
    expect(rest).toContain("Clip");
    expect(rest).toContain("Music you do not hold the rights to.");
    expect(href).toBe("/studio");
  });

  it("renders video_rejected without a note exactly as before", () => {
    const { rest } = describeNotification(
      notif({ type: "video_rejected", video_id: "v-1", video_title: "Clip" }),
    );
    expect(rest).toContain("was not published");
    expect(rest).not.toContain("—  ");
  });

  // A block is NOT a rejection: it takes down content that was live, it is
  // reversible, and the video is hidden from its owner too. Rendering it with
  // the rejection copy would tell a creator their upload never published, which
  // is false, and the type-union switch falling through to "started following"
  // is this repo's most-repeated frontend bug.
  it("renders video_blocked as a take-down of a published video, carrying the moderator's reason", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "video_blocked",
        video_id: "v-1",
        video_title: "Clip",
        moderation_note: "Third-party music you do not hold the rights to",
      }),
    );
    expect(lead).toBe("A moderator");
    expect(rest).toContain("Clip");
    expect(rest).toContain("blocked");
    // The A16 ruling: a creator told only that their work was taken down can
    // neither appeal it nor avoid repeating it.
    expect(rest).toContain("Third-party music you do not hold the rights to");
    expect(rest).not.toContain("started following");
    expect(rest).not.toContain("rejected");
    expect(href).toBe("/studio/content");
  });

  // A block lifted before the creator read the notice deletes the reason, and a
  // moderator may have written none. Both land here, and the copy has to still
  // be a whole sentence rather than one ending in a dangling colon.
  it("renders video_blocked without a reason as the neutral notice it always was", () => {
    const { rest } = describeNotification(
      notif({ type: "video_blocked", video_id: "v-1", video_title: "Clip" }),
    );
    expect(rest).toBe(" blocked “Clip” — it is no longer available to viewers");
    expect(rest).not.toContain(":");
  });

  // The loop video_blocked opened: before this type existed the creator was told
  // their video had been taken down and then nothing at all when it came back,
  // so the only way to find out was to keep checking. A missing case here would
  // render it as "started following", this repo's most-repeated frontend bug.
  it("renders video_unblocked as a restoration, linking to the video that works again", () => {
    const { lead, rest, href } = describeNotification(
      notif({ type: "video_unblocked", video_id: "v-1", video_title: "Clip" }),
    );
    expect(lead).toBe("A moderator");
    expect(rest).toContain("restored");
    expect(rest).toContain("Clip");
    expect(rest).not.toContain("started following");
    expect(rest).not.toContain("blocked");
    expect(href).toBe("/videos/v-1");
  });
});

describe("video_ownership_request", () => {
  // Someone offered the reader a video. The copy names the giver and the video,
  // and the link goes where it can be answered — not to the watch page, which a
  // private video would 404 for the recipient.
  it("names the giver and the video, linking to the ownership requests page", () => {
    const { lead, rest, href } = describeNotification(
      notif({
        type: "video_ownership_request",
        actor: { username: "ada", display_name: "Ada" },
        video_id: "v-1",
        video_title: "Clip",
      }),
    );
    expect(lead).toBe("Ada");
    expect(rest).toBe(" offered you “Clip” — accept or refuse it in Studio");
    expect(href).toBe("/studio/ownership");
  });

  it("has its own glyph, not the follow fallback", () => {
    const own = render(<NotificationTypeIcon type="video_ownership_request" />).container.innerHTML;
    const follow = render(<NotificationTypeIcon type="follow" />).container.innerHTML;
    expect(own).not.toBe(follow);
  });
});

// The chip is decoration, but the WRONG decoration is a claim: the follow glyph
// in a neutral circle is what an unrecognised type falls through to, which is
// how a moderation event comes to look like a new follower. Caught in Chromium
// on the first walkthrough of this type.
describe("NotificationTypeIcon", () => {
  it("gives video_unblocked the moderation shield, not the follow glyph", () => {
    const { container } = render(<NotificationTypeIcon type="video_unblocked" />);
    const blocked = render(<NotificationTypeIcon type="video_blocked" />).container.innerHTML;
    const follow = render(<NotificationTypeIcon type="follow" />).container.innerHTML;
    expect(container.innerHTML).toBe(blocked);
    expect(container.innerHTML).not.toBe(follow);
  });
});

describe("notification pref labels", () => {
  it("covers every switchboard type the backend ships, including new_report and new_video", () => {
    for (const type of [
      "caption_ready",
      "comment",
      "comment_held",
      "comment_mention",
      "comment_reply",
      "follow",
      "message",
      "new_report",
      "new_registration_request",
      "upload_quarantined",
      "federation_follower_request",
      "new_video",
      "report_resolved",
      "report_message",
      "video_rejected",
      "video_blocked",
      "video_unblocked",
      "video_ownership_request",
    ]) {
      expect(TYPE_LABELS[type], `missing TYPE_LABELS entry for ${type}`).toBeDefined();
    }
  });
});

// The failure class this guards: a notification type with no case in
// describeNotification falls through to the trailing "follow" copy, which once
// rendered new_video as "started following". Typing the table as a Record over
// the generated union makes a NEW backend type a compile error here until it is
// given copy, and the loop proves no non-follow type reaches the follow branch.
describe("an instance follower request", () => {
  it("has no channel and points at the instances page", () => {
    const { lead, rest, href } = describeNotification(notif({ type: "federation_follower_request" }));
    expect(lead).toBe("A remote instance");
    expect(rest).toMatch(/follow this instance/);
    expect(href).toBe("/admin/federation/instances");
  });
});

describe("describeNotification is exhaustive over the type union", () => {
  const expected: Record<Notification["type"], { href: string; rest: RegExp }> = {
    follow: { href: "/channels/films", rest: /started following/ },
    comment: { href: "/videos/v-1", rest: /commented on/ },
    comment_reply: { href: "/videos/v-1", rest: /replied to your comment/ },
    comment_held: { href: "/studio/comments", rest: /awaiting your approval/ },
    comment_mention: { href: "/videos/v-1", rest: /mentioned you/ },
    message: { href: "/messages/conv-1", rest: /sent you a message/ },
    new_video: { href: "/videos/v-1", rest: /published/ },
    new_report: { href: "/moderation", rest: /reported a/ },
    new_appeal: { href: "/moderation/appeals", rest: /appealed/ },
    appeal_decided: { href: "/settings/standing", rest: /your appeal/ },
    account_warning: { href: "/settings/standing", rest: /warned you/ },
    staff_message: { href: "/messages/moderators", rest: /sent you a message/ },
    new_registration_request: {
      href: "/admin/registration-requests",
      rest: /waiting for approval/,
    },
    upload_quarantined: { href: "/moderation/quarantine", rest: /quarantine queue/ },
    federation_follower_request: {
      href: "/admin/federation/follower-requests",
      rest: /asked to follow/,
    },
    report_resolved: { href: "#", rest: /your report/ },
    report_message: { href: "#", rest: /message about your report/ },
    video_rejected: { href: "/studio", rest: /rejected/ },
    video_blocked: { href: "/studio/content", rest: /blocked/ },
    video_unblocked: { href: "/videos/v-1", rest: /restored/ },
    caption_ready: { href: "/videos/v-1", rest: /are ready for/ },
    video_ownership_request: { href: "/studio/ownership", rest: /offered you/ },
  };

  for (const [type, want] of Object.entries(expected)) {
    it(`renders ${type} with its own copy and link`, () => {
      const { rest, href } = describeNotification(
        notif({
          type: type as Notification["type"],
          video_id: "v-1",
          video_title: "Clip",
          channel_handle: "films",
          conversation_id: "conv-1",
        }),
      );
      expect(href).toBe(want.href);
      expect(rest).toMatch(want.rest);
      if (type !== "follow") {
        expect(rest).not.toMatch(/started following/);
      }
    });
  }
});
