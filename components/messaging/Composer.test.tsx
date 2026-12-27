// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { setE2EEUser } from "@/lib/e2ee/session";
import { threadDraftBodies } from "@/lib/messaging/drafts";
import { Composer } from "./Composer";

vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { uploadDMAttachment: vi.fn() },
}));
const upload = vi.mocked(api.uploadDMAttachment);
const officeTypes = [
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];
function file(name: string, size = 1, type = "application/pdf") {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
}
function setup() {
  const onSend = vi.fn();
  const { container } = render(<Composer conversationId="conversation" onSend={onSend} />);
  const input = container.querySelector('input[type="file"]')!;
  return { onSend, input, choose: (files: File[]) => fireEvent.change(input, { target: { files } }) };
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  upload.mockImplementation(async (_id, f) => ({ attachment_id: f.name, kind: "pdf", content_type: f.type, filename: f.name, size_bytes: f.size }));
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); setE2EEUser(null); sessionStorage.clear(); });

describe("Composer draft", () => {
  const box = () => screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement;
  beforeEach(() => setE2EEUser("me"));

  it("brings unsent text back when its thread is opened again, and only there", () => {
    const first = render(<Composer conversationId="c1" onSend={vi.fn()} />);
    fireEvent.change(box(), { target: { value: "half a thought" } });
    first.unmount();
    const other = render(<Composer conversationId="c2" onSend={vi.fn()} />);
    expect(box().value).toBe("");
    other.unmount();
    render(<Composer conversationId="c1" onSend={vi.fn()} />);
    expect(box().value).toBe("half a thought");
  });

  it("forgets the draft once the message is handed to the thread", () => {
    const onSend = vi.fn();
    const first = render(<Composer conversationId="c1" onSend={onSend} />);
    fireEvent.change(box(), { target: { value: " on my way " } });
    expect(threadDraftBodies().get("c1")).toBe(" on my way ");
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(onSend).toHaveBeenCalledWith("on my way", []);
    expect(threadDraftBodies().has("c1")).toBe(false);
    first.unmount();
    render(<Composer conversationId="c1" onSend={onSend} />);
    expect(box().value).toBe("");
  });

  it("keeps the draft while a failed attachment blocks sending", async () => {
    upload.mockRejectedValueOnce(new Error("offline"));
    const { choose, onSend } = setup();
    fireEvent.change(box(), { target: { value: "Keep this message" } });
    choose([file("review.pdf")]);
    await screen.findByText("Upload failed.");
    fireEvent.submit(box().closest("form")!);
    expect(onSend).not.toHaveBeenCalled();
    expect(threadDraftBodies().get("conversation")).toBe("Keep this message");
  });
});

describe("Composer attachment contract", () => {
  it.each(["retry", "remove"] as const)("keeps text and a failed attachment until the sender chooses to %s", async recovery => {
    upload.mockRejectedValueOnce(new Error("offline"));
    const { choose, onSend } = setup();
    const textarea = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(textarea, { target: { value: "Keep this message" } });
    choose([file("review.pdf")]);
    await screen.findByText("Upload failed.");
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.submit(textarea.closest("form")!);
    expect(onSend).not.toHaveBeenCalled();
    expect((textarea as HTMLTextAreaElement).value).toBe("Keep this message");
    expect(screen.getByText("Retry or remove failed attachments before sending.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: recovery === "retry" ? "Retry" : "Remove attachment review.pdf" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(onSend).toHaveBeenCalledWith("Keep this message", recovery === "retry" ? ["review.pdf"] : []);
  });

  it("explains desktop keyboard behavior beside the composer", () => {
    setup();
    expect(screen.getByText("Enter to send · Shift+Enter for a new line")).toBeTruthy();
  });

  it("keeps Enter as a newline and omits the desktop hint on touch devices", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { onSend } = setup();
    const textarea = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(textarea, { target: { value: "A new line" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByText("Enter to send · Shift+Enter for a new line")).toBeNull();
  });

  it("sends all 30 attachments, including the exact 100 MiB boundary", async () => {
    const { choose, onSend } = setup();
    const files = Array.from({ length: 30 }, (_, i) => file(`${i}.pdf`, i === 0 ? 100 * 1024 * 1024 : 1));
    choose(files);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(30));
    await waitFor(() => expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(onSend).toHaveBeenCalledWith("", files.map(f => f.name));
  });

  it("refuses an overflowing selection visibly without silently dropping files", () => {
    const { choose } = setup();
    choose(Array.from({ length: 31 }, (_, i) => file(`${i}.pdf`)));
    expect(screen.getByRole("alert").textContent).toContain("at most 30");
    expect(upload).not.toHaveBeenCalled();
  });

  it("counts existing pending attachments when refusing an extra selection", async () => {
    const { choose } = setup();
    choose(Array.from({ length: 29 }, (_, i) => file(`${i}.pdf`)));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(29));
    choose([file("extra.pdf"), file("overflow.pdf")]);
    expect(screen.getByRole("alert").textContent).toContain("at most 30");
    expect(upload).toHaveBeenCalledTimes(29);
  });

  it.each(officeTypes)("uploads and exposes %s in the picker", async type => {
    const { choose, input } = setup();
    expect(input.getAttribute("accept")).toContain(type);
    choose([file("office", 1, type)]);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  });

  it("rejects 100 MiB plus one byte and unsupported types before upload", () => {
    const { choose } = setup();
    choose([file("large.pdf", 100 * 1024 * 1024 + 1)]);
    expect(screen.getByRole("alert").textContent).toContain("100 MiB");
    choose([file("program.exe", 1, "application/x-msdownload")]);
    expect(screen.getByRole("alert").textContent).toContain("isn't supported");
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([[413, "Too large (max 100 MiB)."], [415, "Unsupported type."], [422, "Couldn't be attached."], [503, "Attachments unavailable."]] as const)("preserves server %s failure and supports explicit retry", async (status, message) => {
    upload.mockRejectedValueOnce(new ApiError({ status, message, code: "upload_failed" }));
    const { choose, onSend } = setup(); choose([file("retry.pdf")]);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(false));
    expect(upload).toHaveBeenCalledTimes(2);
  });
});
