import { describe, expect, it } from "vitest";
import {
  generateCountdownGif,
  parseCountdownTargetMs,
} from "../src/countdown-gif";
import { handleRequest } from "../src/index";
import type { Env } from "../src/types";

function makeMinimalEnv(): Env {
  return {
    ENVIRONMENT: "development",
    PRODUCT_ID: "com.stockstudiopro.desktop",
    ISSUER: "stockstudiopro-license-server",
    DEFAULT_DEVICE_LIMIT: "2",
    LEASE_TTL_DAYS: "7",
    MAX_CLOCK_SKEW_SECONDS: "300",
    LICENSE_KEY_PEPPER_VERSION: "1",
    LICENSE_SIGNING_KID: "test-kid",
    LICENSE_KEY_PEPPER: "test-pepper-0123456789abcdef0123",
    ADMIN_TOKEN_PEPPER: "test-admin-pepper-0123456789abcd",
    IP_HASH_SALT: "test-ip-salt-0123456789abcdef012",
    LICENSE_SIGNING_PRIVATE_KEY_JWK: "{}",
    LICENSE_SIGNING_PUBLIC_KEY_BASE64: "",
    DB: {} as D1Database,
  };
}

function countGifFrames(bytes: Uint8Array): number {
  let frames = 0;
  for (let i = 0; i < bytes.length - 1; i++) {
    // Graphic Control Extension introducer (0x21 0xF9 0x04) precedes every frame
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
      frames++;
    }
  }
  return frames;
}

function containsAscii(bytes: Uint8Array, needle: string): boolean {
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

describe("Public Animated GIF89a Countdown Endpoint", () => {
  const targetIso = "2027-01-25T00:00:00+07:00";
  const targetMs = Date.parse(targetIso);

  it("parses both %2B and unencoded space-decoded + timezone offsets", () => {
    const encoded = new URL(
      "https://example.com/v1/public/countdown.gif?target=2027-01-25T00:00:00%2B07:00"
    ).searchParams.get("target");
    const unencoded = new URL(
      "https://example.com/v1/public/countdown.gif?target=2027-01-25T00:00:00+07:00"
    ).searchParams.get("target");

    expect(parseCountdownTargetMs(encoded)).toBe(targetMs);
    expect(parseCountdownTargetMs(unencoded)).toBe(targetMs);
    expect(parseCountdownTargetMs("not-a-date")).toBe(targetMs);
    expect(parseCountdownTargetMs(null)).toBe(targetMs);
  });

  it("returns valid 60-frame GIF89a via GET /v1/public/countdown.gif", async () => {
    const now = new Date("2026-12-27T05:00:00Z");
    const env = makeMinimalEnv();

    const start = performance.now();
    const res = await handleRequest(
      new Request(
        "https://stockstudio-pro-license-production.pages.dev/v1/public/countdown.gif?target=2027-01-25T00:00:00%2B07:00"
      ),
      env,
      now
    );
    const elapsedMs = performance.now() - start;

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/gif");
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(res.headers.get("CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("Pragma")).toBe("no-cache");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const bytes = new Uint8Array(await res.arrayBuffer());
    const header = String.fromCharCode(...bytes.slice(0, 6));
    expect(header).toBe("GIF89a");
    expect(bytes[bytes.length - 1]).toBe(0x3b);
    expect(containsAscii(bytes, "NETSCAPE2.0")).toBe(true);
    expect(countGifFrames(bytes)).toBe(60);
    expect(bytes.byteLength).toBeLessThan(50_000);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it("produces identical output for %2B07:00 and unencoded +07:00 query params", async () => {
    const now = new Date("2026-12-27T05:00:00Z");
    const env = makeMinimalEnv();

    const r1 = await handleRequest(
      new Request(
        "https://example.com/v1/public/countdown.gif?target=2027-01-25T00:00:00%2B07:00&frames=5"
      ),
      env,
      now
    );
    const r2 = await handleRequest(
      new Request(
        "https://example.com/v1/public/countdown.gif?target=2027-01-25T00:00:00+07:00&frames=5"
      ),
      env,
      now
    );

    const b1 = new Uint8Array(await r1.arrayBuffer());
    const b2 = new Uint8Array(await r2.arrayBuffer());
    expect(b1).toEqual(b2);
  });

  it("handles HEAD request with empty body and proper headers", async () => {
    const env = makeMinimalEnv();
    const res = await handleRequest(
      new Request("https://example.com/v1/public/countdown.gif", {
        method: "HEAD",
      }),
      env,
      new Date("2026-12-27T05:00:00Z")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/gif");
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it("handles minute rollover cleanly (01 -> 00 -> 59)", () => {
    const nowMs = targetMs - (3 * 3600 + 5 * 60 + 2) * 1000;
    const gif = generateCountdownGif({
      targetMs,
      nowMs,
      requestedFrames: 6,
    });
    expect(gif.launched).toBe(false);
    expect(gif.frameCount).toBe(6);
    expect(countGifFrames(gif.bytes)).toBe(6);
    expect(gif.bytes[gif.bytes.length - 1]).toBe(0x3b);
  });

  it("handles 3-digit day counts without out-of-bounds errors", () => {
    const nowMs = targetMs - (120 * 86400 + 14 * 3600 + 38 * 60 + 59) * 1000;
    const gif = generateCountdownGif({
      targetMs,
      nowMs,
      requestedFrames: 4,
    });
    expect(gif.launched).toBe(false);
    expect(gif.frameCount).toBe(4);
    expect(gif.bytes[gif.bytes.length - 1]).toBe(0x3b);
  });

  it("returns 1 static frame without NETSCAPE2.0 when already launched", () => {
    const gif = generateCountdownGif({
      targetMs,
      nowMs: targetMs + 10_000,
      requestedFrames: 60,
    });
    expect(gif.launched).toBe(true);
    expect(gif.frameCount).toBe(1);
    expect(countGifFrames(gif.bytes)).toBe(1);
    expect(containsAscii(gif.bytes, "NETSCAPE2.0")).toBe(false);
    expect(gif.bytes[gif.bytes.length - 1]).toBe(0x3b);
  });
});
