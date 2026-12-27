import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";

import type { CryptoAccount, CryptoProvider } from "./crypto";
import { E2EEEngine, MIN_ONE_TIME_KEYS, OTK_UPLOAD_BATCH } from "./engine";
import type { ClaimedDevice } from "./envelope";
import type { E2EEStore, OwnMessageRecord, StoredDevice, TransferredMessage } from "./store";

// A deterministic fake Olm account — the crypto seam the engine talks to. It
// records nothing secret; encrypt/decrypt are trivial so the engine's
// orchestration (register → upload OTKs → persist; replenish threshold; fan-out)
// can be tested in Node without the WASM runtime.
class FakeAccount implements CryptoAccount {
  readonly identityKey = "idk-self";
  readonly signingKey = "sgk-self";
  // Peer identity keys we hold an outbound session with — the fake's stand-in for
  // Olm's session map. Establishing one consumes the claimed key exactly once,
  // which is what makes "claim only when there is no session" observable.
  readonly sessions = new Set<string>();
  fingerprint(): string {
    return this.signingKey;
  }
  generateOneTimeKeys(count: number) {
    return Array.from({ length: count }, (_, i) => ({ key_id: `k${i}`, key: `otk${i}` }));
  }
  hasOutboundSession(identityKey: string) {
    return this.sessions.has(identityKey);
  }
  encryptFor(device: ClaimedDevice, plaintext: string) {
    if (!this.sessions.has(device.identity_key)) {
      if (!device.one_time_key) return null;
      this.sessions.add(device.identity_key);
    }
    return { message_type: 0 as const, ciphertext: `${device.device_id}:${plaintext}` };
  }
  decryptFrom() {
    return "plaintext";
  }
  serialize() {
    return "{pickle}";
  }
  dispose() {}
}

class MemStore implements E2EEStore {
  transfers = new Map<string, TransferredMessage>();
  checkpoints = new Map<string, string>();
  async readHistoryBefore(device: string) { return this.checkpoints.get(device) ?? null; }
  async saveHistory(device: string, rows: TransferredMessage[], before?: string) {
    if (before) this.checkpoints.set(device, before);
    for (const row of rows) this.transfers.set(`${device} ${row.conversationId} ${row.id}`, row);
  }
  async readHistory(device: string, conversationId: string) {
    return [...this.transfers].filter(([key]) => key.startsWith(`${device} ${conversationId} `)).map(([, row]) => row);
  }
  record: StoredDevice | null = null;
  plaintexts = new Map<string, string>();
  // Mirrors the IndexedDB `outbox` store: keyed by "<conversationId> <id>".
  own = new Map<string, OwnMessageRecord>();
  async load() {
    return this.record;
  }
  async save(device: StoredDevice) {
    this.record = device;
  }
  async clear() {
    this.record = null;
    this.plaintexts.clear();
    this.own.clear();
    this.transfers.clear();
    this.checkpoints.clear();
  }
  async loadPlaintext(envelopeId: string) {
    return this.plaintexts.get(envelopeId) ?? null;
  }
  async savePlaintext(envelopeId: string, plaintext: string) {
    this.plaintexts.set(envelopeId, plaintext);
  }
  async saveOwnMessage(rec: OwnMessageRecord) {
    this.own.set(`${rec.conversationId} ${rec.id}`, rec);
  }
  async listOwnMessages(conversationId: string) {
    return [...this.own.values()].filter((r) => r.conversationId === conversationId);
  }
}

const provider: CryptoProvider = {
  create: async () => new FakeAccount(),
  restore: async () => new FakeAccount(),
};

/** One row of a device-directory response (E2EEDevice on the wire). */
function device(id: string, userId: string, suffix: string) {
  return {
    id,
    user_id: userId,
    device_name: id,
    identity_key: `idk-${suffix}`,
    signing_key: `sgk-${suffix}`,
    created_at: "t",
    last_seen_at: "t",
  };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("E2EEEngine", () => {
  let store: MemStore;
  let engine: E2EEEngine;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    store = new MemStore();
    engine = new E2EEEngine(provider, store);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function route(handler: (url: string, init: RequestInit) => Response) {
    fetchMock.mockImplementation((url: string, init: RequestInit = {}) =>
      Promise.resolve(handler(url, init)),
    );
  }

  function bodyOf(call: number): unknown {
    const init = fetchMock.mock.calls[call][1] as RequestInit;
    return JSON.parse(init.body as string);
  }

  it("setupDevice registers keys, uploads a full OTK batch, and persists the device", async () => {
    route((url) => {
      if (url.endsWith("/e2ee/devices")) {
        return json({
          id: "dev-1",
          user_id: "u1",
          device_name: "Laptop",
          identity_key: "idk-self",
          signing_key: "sgk-self",
          created_at: "t",
          last_seen_at: "t",
        });
      }
      if (url.endsWith("/one-time-keys")) return json({ unclaimed: OTK_UPLOAD_BATCH });
      throw new Error(`unexpected ${url}`);
    });

    const device = await engine.setupDevice("Laptop");
    expect(device).toEqual({ device_id: "dev-1", device_name: "Laptop", fingerprint: "sgk-self", registeredAt: "t" });

    // register call carried the public keys…
    expect(bodyOf(0)).toEqual({
      device_name: "Laptop",
      identity_key: "idk-self",
      signing_key: "sgk-self",
    });
    // …and a full batch of one-time keys was uploaded.
    const upload = bodyOf(1) as { one_time_keys: unknown[] };
    expect(upload.one_time_keys).toHaveLength(OTK_UPLOAD_BATCH);

    // The pickled device is persisted (device-bound storage).
    expect(store.record?.deviceId).toBe("dev-1");
    expect(store.record?.pickle).toBe("{pickle}");
    expect(store.record?.pickleKey).toBeTruthy();
  });

  describe("automatic device preparation", () => {
    let registered: boolean;
    let failRegistration: boolean;
    let failUpload: boolean;
    beforeEach(() => {
      registered = false;
      failRegistration = false;
      failUpload = false;
      route((url, init) => {
        if (url.endsWith("/e2ee/devices")) {
          if (init.method !== "POST") return json({ devices: registered ? [device("dev-1", "u1", "self")] : [] });
          expect(store.record?.pickle).toBeTruthy(); // Private state is durable first.
          registered = true;
          if (failRegistration) throw new Error("registration response lost");
          return json(device("dev-1", "u1", "self"));
        }
        if (url.endsWith("/one-time-keys/count")) return json({ count: 5 });
        if (url.endsWith("/one-time-keys")) {
          expect(store.record?.pendingOneTimeKeys).toEqual(JSON.parse(init.body as string).one_time_keys);
          if (failUpload) throw new Error("upload response lost");
          return json({ unclaimed: 30 });
        }
        throw new Error(`unexpected ${url}`);
      });
    });

    it("registers once when callers prepare concurrently", async () => {
      const prepared = await Promise.all([engine.ensureDevice(), engine.ensureDevice()]);
      expect(prepared[0]).toEqual(prepared[1]);
      expect(fetchMock.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(2);
    });

    it("publishes nothing and remains unready when initial persistence fails", async () => {
      vi.spyOn(store, "save").mockRejectedValueOnce(new Error("disk full"));
      await expect(engine.setupDevice("Laptop")).rejects.toThrow("disk full");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await engine.currentDevice()).toBeNull();
    });

    it("recovers an uncertain registration using the persisted identity", async () => {
      failRegistration = true;
      await expect(engine.ensureDevice()).rejects.toThrow("could not reach the server");
      expect(store.record?.deviceId).toBe("");
      const reloaded = new E2EEEngine(provider, store);
      expect((await reloaded.ensureDevice()).device_id).toBe("dev-1");
      expect(fetchMock.mock.calls.filter(([url, init]) => url.endsWith("/e2ee/devices") && init.method === "POST")).toHaveLength(1);
    });

    it("retries a durable prekey batch after reload without registering again", async () => {
      failUpload = true;
      await expect(engine.ensureDevice()).rejects.toThrow("could not reach the server");
      const pending = store.record?.pendingOneTimeKeys;
      expect(pending).toHaveLength(OTK_UPLOAD_BATCH);
      expect(await engine.currentDevice()).toBeNull();
      failUpload = false;
      const retry = Date.now();
      await new E2EEEngine(provider, store).ensureDevice();
      const restored = await new E2EEEngine(provider, store).currentDevice();
      expect(restored?.activatedAt).toBeGreaterThanOrEqual(retry);
      const uploads = fetchMock.mock.calls.filter(([url]) => url.endsWith("/one-time-keys"));
      expect(uploads.map(([, init]) => JSON.parse(init.body).one_time_keys)).toEqual([pending, pending]);
      expect(store.record?.pendingOneTimeKeys).toBeUndefined();
    });

    it("replenishes from the saved batch after an interrupted upload", async () => {
      await engine.ensureDevice();
      failUpload = true;
      await expect(engine.replenishOneTimeKeys()).rejects.toThrow("could not reach the server");
      expect(store.record?.pendingOneTimeKeys).toHaveLength(OTK_UPLOAD_BATCH - 5);
      failUpload = false;
      await new E2EEEngine(provider, store).ensureDevice();
      expect(store.record?.pendingOneTimeKeys).toBeUndefined();
    });

    it("does not rotate a device missing from the account directory", async () => {
      await engine.ensureDevice();
      registered = false;
      await expect(new E2EEEngine(provider, store).ensureDevice()).rejects.toThrow(/removed|registered/i);
      expect(store.record?.deviceId).toBe("dev-1");
    });

    it("keeps an activated device usable after failed refill and retries its saved batch", async () => {
      await engine.ensureDevice();
      const previous = fetchMock.getMockImplementation() as (url: string, init: RequestInit) => Promise<Response>;
      fetchMock.mockImplementation((url: string, init: RequestInit = {}) => {
        if (url.includes("/users/u-peer/e2ee/devices")) return Promise.resolve(json({ devices: [device("peer", "u-peer", "peer")] }));
        if (url.includes("/users/u-peer/e2ee/claim")) return Promise.resolve(json({ claims: [{
          device_id: "peer", identity_key: "idk-peer", signing_key: "sgk-peer",
          one_time_key: { key_id: "peer-key", key: "peer-otk" },
        }] }));
        return previous(url, init);
      });
      await engine.encryptMessage("u-peer", "u1", "before refill");
      failUpload = true;
      await expect(engine.replenishOneTimeKeys()).rejects.toThrow("could not reach the server");
      const pending = store.record?.pendingOneTimeKeys;
      expect(await engine.currentDevice()).not.toBeNull();
      await expect(engine.encryptMessage("u-peer", "u1", "during refill retry")).resolves.toMatchObject({
        envelopes: [{ recipient_device_id: "peer" }],
      });
      expect(fetchMock.mock.calls.filter(([url]) => url.includes("/e2ee/claim"))).toHaveLength(1);
      const reloaded = new E2EEEngine(provider, store);
      expect(await reloaded.currentDevice()).not.toBeNull();
      failUpload = false;
      await reloaded.ensureDevice();
      const uploads = fetchMock.mock.calls.filter(([url]) => url.endsWith("/one-time-keys")).slice(-2);
      expect(uploads.map(([, init]) => JSON.parse(init.body).one_time_keys)).toEqual([pending, pending]);
      expect(store.record?.pendingOneTimeKeys).toBeUndefined();
    });

    it("forgets a device while its account is still restoring", async () => {
      store.record = { deviceId: "dev-1", deviceName: "Laptop", pickle: "{pickle}", pickleKey: "pk" };
      const account = new FakeAccount();
      const dispose = vi.spyOn(account, "dispose");
      let finish!: (account: CryptoAccount) => void;
      const restore = vi.fn(() => new Promise<CryptoAccount>((resolve) => { finish = resolve; }));
      const interrupted = new E2EEEngine({ ...provider, restore }, store);
      const opening = expect(interrupted.currentDevice()).rejects.toThrow(/changed|reset/i);
      await vi.waitFor(() => expect(restore).toHaveBeenCalledOnce());
      await interrupted.forgetDevice();
      finish(account);
      await opening;
      expect(dispose).toHaveBeenCalledOnce();
      expect(await interrupted.currentDevice()).toBeNull();
      expect(store.record).toBeNull();
    });

    it("forgets after an interrupted registration and cancels already queued preparation", async () => {
      let finish!: (response: Response) => void;
      fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
      const preparing = expect(engine.ensureDevice()).rejects.toThrow(/changed|reset/i);
      const queued = expect(engine.ensureDevice()).rejects.toThrow(/changed|reset/i);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      const forgetting = engine.forgetDevice();
      finish(json(device("dev-1", "u1", "self")));
      await Promise.all([preparing, queued, forgetting]);
      expect(await engine.currentDevice()).toBeNull();
      expect(store.record).toBeNull();
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("stops after session invalidation during registration", async () => {
      let valid = true;
      const guarded = new E2EEEngine(provider, store, () => { if (!valid) throw new Error("session changed"); });
      fetchMock.mockImplementationOnce(async () => {
        valid = false;
        return json(device("dev-1", "u1", "self"));
      });
      await expect(guarded.ensureDevice()).rejects.toThrow("session changed");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(store.record?.deviceId).toBe("");
    });
  });

  // The number people compare is made from both keys, so both must be handed
  // to the display: this device's from the account it holds, the other
  // person's from their published devices, oldest first so the numbering holds.
  it("gives the display both keys of this device and of each of the other person's", async () => {
    store.record = { deviceId: "mine-1", deviceName: "Laptop", pickle: "{pickle}", pickleKey: "pk" };
    route((url) => {
      if (url.includes("/users/u-peer/e2ee/devices")) {
        return json({ devices: [
          { ...device("peer-new", "u-peer", "new"), created_at: "2026-02-01T00:00:00Z" },
          { ...device("peer-old", "u-peer", "old"), created_at: "2026-01-01T00:00:00Z" },
        ] });
      }
      throw new Error(`unexpected ${url}`);
    });
    expect(await engine.localFingerprint()).toEqual({
      device_id: "mine-1", device_name: "Laptop", identity_key: "idk-self", fingerprint: "sgk-self",
    });
    expect(await engine.peerFingerprints("u-peer")).toEqual([
      { device_id: "peer-old", identity_key: "idk-old", fingerprint: "sgk-old" },
      { device_id: "peer-new", identity_key: "idk-new", fingerprint: "sgk-new" },
    ]);
  });

  it("replenishOneTimeKeys tops up only when below the floor", async () => {
    store.record = {
      deviceId: "dev-1",
      deviceName: "Laptop",
      pickle: "{pickle}",
      pickleKey: "pk",
    };

    // Below the floor → uploads enough to refill to the batch size.
    let count = 5;
    route((url) => {
      if (url.endsWith("/one-time-keys/count")) return json({ count });
      if (url.endsWith("/one-time-keys")) return json({ unclaimed: OTK_UPLOAD_BATCH });
      throw new Error(`unexpected ${url}`);
    });
    await engine.replenishOneTimeKeys();
    const upload = bodyOf(1) as { one_time_keys: unknown[] };
    expect(upload.one_time_keys).toHaveLength(OTK_UPLOAD_BATCH - 5);

    // At/above the floor → no upload happens.
    fetchMock.mockClear();
    count = MIN_ONE_TIME_KEYS;
    await engine.replenishOneTimeKeys();
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the count check
  });

  describe("encryptMessage", () => {
    // The directory rows the read-only device lookups return. `device_id` here is
    // `id` on the wire — E2EEDevice, not E2EEClaim.
    const peerDevice = device("peer-1", "u-peer", "peer");
    const myOtherDevice = device("mine-2", "u-me", "mine-2");
    const myCurrentDevice = device("mine-1", "u-me", "self");

    // Counts every destructive claim so a test can assert one was NOT made.
    let claims: string[];

    function routeDirectoryAndClaims(opts: { peer?: unknown[]; mine?: unknown[]; exhausted?: boolean } = {}) {
      const peers = opts.peer ?? [peerDevice];
      const mine = opts.mine ?? [myOtherDevice, myCurrentDevice];
      route((url, init) => {
        if (url.includes("/users/u-peer/e2ee/devices")) return json({ devices: peers });
        // The caller's own devices come from the self-scoped listing.
        if (url.endsWith("/api/v1/e2ee/devices") && (init.method ?? "GET") === "GET") {
          return json({ devices: mine });
        }
        const claim = /\/users\/([^/]+)\/e2ee\/claim$/.exec(url);
        if (claim) {
          const userId = claim[1];
          claims.push(userId);
          const devices = userId === "u-peer" ? peers : mine;
          return json({
            user_id: userId,
            claims: (devices as { id: string; identity_key: string; signing_key: string }[]).map(
              (d) => ({
                device_id: d.id,
                identity_key: d.identity_key,
                signing_key: d.signing_key,
                one_time_key: userId === "u-peer" && opts.exhausted ? null : { key_id: "k", key: "otk" },
              }),
            ),
          });
        }
        throw new Error(`unexpected ${url}`);
      });
    }

    beforeEach(() => {
      claims = [];
      store.record = {
        deviceId: "mine-1",
        deviceName: "Laptop",
        pickle: "{pickle}",
        pickleKey: "pk",
      };
    });

    it("fans out to the peer's devices and the caller's OTHER devices", async () => {
      routeDirectoryAndClaims();
      const result = await engine.encryptMessage("u-peer", "u-me", "hello");
      expect(result.sender_device_id).toBe("mine-1");
      // mine-1 is this device — it wrote the plaintext and is excluded.
      expect(result.envelopes.map((e) => e.recipient_device_id).sort()).toEqual([
        "mine-2",
        "peer-1",
      ]);
      expect(result.skipped).toEqual([]);
    });

    it.each([false, true])("rejects self-only delivery when peer keys are absent (exhausted: %s)", async (exhausted) => {
      routeDirectoryAndClaims({ peer: exhausted ? [peerDevice] : [], exhausted });
      await expect(engine.encryptMessage("u-peer", "u-me", "hello")).rejects.toThrow(/not ready/i);
    });

    // Claiming is destructive and unfilterable: the backend hands out one
    // single-use prekey for EVERY device of the target user. Claiming on every
    // send drained a peer's pool in ~30 messages, locking genuinely NEW devices
    // out of ever establishing a session. Once a session exists we need no key.
    it("does not claim again for a device it already has a session with", async () => {
      routeDirectoryAndClaims();

      await engine.encryptMessage("u-peer", "u-me", "first");
      expect(claims).toEqual(["u-peer", "u-me"]);

      // Second send over the SAME sessions: no prekey may be consumed.
      const second = await engine.encryptMessage("u-peer", "u-me", "second");
      expect(claims).toEqual(["u-peer", "u-me"]);
      expect(second.envelopes.map((e) => e.recipient_device_id).sort()).toEqual([
        "mine-2",
        "peer-1",
      ]);
      expect(second.skipped).toEqual([]);
    });

    it("claims again only for the user who added a device we cannot reach", async () => {
      routeDirectoryAndClaims();
      await engine.encryptMessage("u-peer", "u-me", "first");
      claims = [];

      // The peer adds a second device; nothing about our side changed.
      routeDirectoryAndClaims({ peer: [peerDevice, device("peer-2", "u-peer", "peer-2")] });
      const result = await engine.encryptMessage("u-peer", "u-me", "second");

      expect(claims).toEqual(["u-peer"]); // NOT u-me — every device of ours is reachable
      expect(result.envelopes.map((e) => e.recipient_device_id).sort()).toEqual([
        "mine-2",
        "peer-1",
        "peer-2",
      ]);
    });

    // The server bounds how often one caller may claim one person's keys. A
    // refused claim means "no new keys for now", not "nothing can be sent":
    // every session that already exists still works.
    it("still reaches the devices it has sessions with when a claim is refused for now", async () => {
      routeDirectoryAndClaims();
      await engine.encryptMessage("u-peer", "u-me", "first");

      const refused = () => new Response(JSON.stringify({ code: "rate_limited", message: "too often" }), {
        status: 429, headers: { "content-type": "application/json", "retry-after": "120" },
      });
      route((url) => {
        if (url.includes("/users/u-peer/e2ee/devices")) return json({ devices: [peerDevice, device("peer-2", "u-peer", "peer-2")] });
        if (url.endsWith("/api/v1/e2ee/devices")) return json({ devices: [myCurrentDevice, device("mine-2", "u-me", "mine-2")] });
        if (url.includes("/e2ee/claim")) return refused();
        throw new Error(`unexpected ${url}`);
      });
      const result = await engine.encryptMessage("u-peer", "u-me", "second");
      expect(result.envelopes.map((e) => e.recipient_device_id).sort()).toEqual(["mine-2", "peer-1"]);
      expect(result.skipped).toEqual(["peer-2"]);
    });

    it("rejects delivery when every peer device is unreachable", async () => {
      // The peer's pool is empty: the claim comes back with a null key and there
      // is no session to fall back on.
      route((url) => {
        if (url.includes("/users/u-peer/e2ee/devices")) return json({ devices: [peerDevice] });
        if (url.endsWith("/api/v1/e2ee/devices")) return json({ devices: [myCurrentDevice] });
        if (url.includes("/users/u-peer/e2ee/claim")) {
          return json({
            user_id: "u-peer",
            claims: [
              {
                device_id: "peer-1",
                identity_key: "idk-peer",
                signing_key: "sgk-peer",
                one_time_key: null,
              },
            ],
          });
        }
        throw new Error(`unexpected ${url}`);
      });

      await expect(engine.encryptMessage("u-peer", "u-me", "hello")).rejects.toMatchObject({
        name: "PeerNotReadyError", skipped: ["peer-1"],
      });
    });
  });

  // The sending device is deliberately excluded from the fan-out (it wrote the
  // plaintext), and the backend only ever returns envelopes addressed to the
  // caller's OWN devices — so a sender's list-messages comes back EMPTY for
  // everything it sent. Without a local record of what we sent, every remount of
  // the thread loses our side of the conversation. These tests pin the outbox.
  describe("the sender's own messages", () => {
    const peerClaim: ClaimedDevice = {
      device_id: "peer-1",
      identity_key: "idk-peer",
      signing_key: "sgk-peer",
      one_time_key: { key_id: "k", key: "otk" },
    };

    function routeSendAndList() {
      route((url) => {
        if (url.includes("/users/u-peer/e2ee/devices")) {
          return json({ devices: [device("peer-1", "u-peer", "peer")] });
        }
        if (url.endsWith("/api/v1/e2ee/devices")) {
          return json({ devices: [device("mine-1", "u-me", "self")] });
        }
        if (url.includes("/users/u-peer/e2ee/claim")) {
          return json({ user_id: "u-peer", claims: [peerClaim] });
        }
        if (url.includes("/users/u-me/e2ee/claim")) return json({ user_id: "u-me", claims: [] });
        if (url.includes("/conversations/conv-1/messages")) {
          // Exactly what the server hands the SENDER back: nothing.
          return json({ envelopes: [], limit: 20, offset: 0 });
        }
        throw new Error(`unexpected ${url}`);
      });
    }

    beforeEach(() => {
      store.record = {
        deviceId: "mine-1",
        deviceName: "Laptop",
        pickle: "{pickle}",
        pickleKey: "pk",
      };
      routeSendAndList();
    });

    it("persists a device-specific history checkpoint only after a successful automatic import", async () => {
      const cutoff = "2026-06-01T00:00:00Z";
      const row = { id: "old", conversationId: "c", text: "hello", mine: false, created_at: "2026-05-01T00:00:00Z" };
      const fresh = new E2EEEngine(provider, store);
      expect(await fresh.historyBefore()).toBeNull();
      await expect(engine.importHistory("wrong-device", [row], cutoff)).rejects.toThrow();
      expect(await fresh.historyBefore()).toBeNull();
      await engine.importHistory("mine-1", [row], cutoff);
      await fresh.importHistory("mine-1", [row]); // A later manual transfer preserves progress.
      expect(await new E2EEEngine(provider, store).historyBefore()).toBe(cutoff);
      await fresh.forgetDevice();
      expect(await fresh.historyBefore()).toBeNull();
      expect(await store.readHistoryBefore("mine-1")).toBeNull();
    });

    it("keeps imported history separate from authenticated envelopes and clears it with the device", async () => {
      const row = { id: "e", conversationId: "c", text: "transferred", mine: false, created_at: "2026-01-01T00:00:00Z" };
      await store.savePlaintext("e", "original");
      await expect(engine.importHistory("replaced", [row])).rejects.toThrow();
      await engine.importHistory("mine-1", [row]);
      await engine.importHistory("mine-1", [row]);
      const fresh = new E2EEEngine(provider, store);
      expect(await fresh.transferredMessages("c")).toEqual([row]);
      expect(await fresh.transferredMessages("another")).toEqual([]);
      expect(await fresh.ownMessages("c")).toEqual([]);
      expect(await store.loadPlaintext("e")).toBe("original");
      await fresh.forgetDevice();
      expect(await fresh.transferredMessages("c")).toEqual([]);
      expect(store.transfers.size).toBe(0);
    });

    it("survive a remount even though the server returns the sender no envelopes", async () => {
      const sent = await engine.encryptMessage("u-peer", "u-me", "meet at noon");
      expect(sent.envelopes.length).toBeGreaterThan(0);
      await engine.recordOwnMessage({
        id: "m1",
        conversationId: "conv-1",
        text: "meet at noon",
        created_at: "2026-01-01T00:00:00.000Z",
        recipient_user_id: "u-peer",
      });

      // The server side of the story: the sender's own list is empty.
      const listed = await api.getConversationMessages("conv-1");
      expect("envelopes" in listed ? listed.envelopes : null).toEqual([]);

      // A FRESH engine over the SAME store is a page reload / thread remount.
      const reloaded = new E2EEEngine(provider, store);
      expect(await reloaded.ownMessages("conv-1")).toEqual([
        {
          id: "m1",
          conversationId: "conv-1",
          text: "meet at noon",
          created_at: "2026-01-01T00:00:00.000Z",
          recipient_user_id: "u-peer",
        },
      ]);
      // …and they stay scoped to their own conversation.
      expect(await reloaded.ownMessages("conv-2")).toEqual([]);
    });

    it("are returned oldest→newest with expired (disappearing) ones dropped", async () => {
      const past = new Date(Date.now() - 60_000).toISOString();
      const future = new Date(Date.now() + 60_000).toISOString();
      await engine.recordOwnMessage({
        id: "m2",
        conversationId: "conv-1",
        text: "second",
        created_at: "2026-01-01T00:00:02.000Z",
      });
      await engine.recordOwnMessage({
        id: "m1",
        conversationId: "conv-1",
        text: "first",
        created_at: "2026-01-01T00:00:01.000Z",
      });
      await engine.recordOwnMessage({
        id: "m3",
        conversationId: "conv-1",
        text: "gone",
        created_at: "2026-01-01T00:00:03.000Z",
        expires_at: past,
      });
      await engine.recordOwnMessage({
        id: "m4",
        conversationId: "conv-1",
        text: "still here",
        created_at: "2026-01-01T00:00:04.000Z",
        expires_at: future,
      });

      expect((await engine.ownMessages("conv-1")).map((r) => r.text)).toEqual([
        "first",
        "second",
        "still here",
      ]);
    });

    it("are wiped along with the device by forgetDevice", async () => {
      await engine.recordOwnMessage({
        id: "m1",
        conversationId: "conv-1",
        text: "meet at noon",
        created_at: "2026-01-01T00:00:00.000Z",
      });
      await engine.forgetDevice();
      expect(await engine.ownMessages("conv-1")).toEqual([]);
      expect(store.own.size).toBe(0);
    });
  });
});
