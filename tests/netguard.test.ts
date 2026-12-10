import { describe, expect, it } from "vitest";
import {
  isPublicIp,
  pickSafeAddress,
  UrlRejectedError,
  validateUrl,
} from "../supabase/functions/_shared/smart-import/netguard";

const reason = (fn: () => unknown) => {
  try {
    fn();
    return "accepted";
  } catch (e) {
    return e instanceof UrlRejectedError ? e.reason : "other";
  }
};

describe("isPublicIp", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.2.5",
    "::1", "::", "fe80::1", "fc00::1", "fd00:ec2::254", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
    "2001:db8::1", "2002:7f00:1::1", "64:ff9b::7f00:1", "ff02::1", "2001::1",
  ])("blocks %s", (ip) => expect(isPublicIp(ip)).toBe(false));

  it.each(["93.184.216.34", "8.8.8.8", "185.60.216.35", "2606:4700::6810:84e5", "2a00:1450:4001:80b::200e"])(
    "allows %s",
    (ip) => expect(isPublicIp(ip)).toBe(true),
  );

  it("rejects malformed addresses", () => {
    expect(isPublicIp("999.1.1.1")).toBe(false);
    expect(isPublicIp("1.2.3")).toBe(false);
    expect(isPublicIp("fe80::1%eth0")).toBe(false);
    expect(isPublicIp("not-an-ip")).toBe(false);
  });
});

describe("validateUrl", () => {
  it("accepts public http(s) URLs", () => {
    expect(validateUrl("https://www.habima.co.il/shows/x/").hostname).toBe("www.habima.co.il");
    expect(validateUrl("http://example.com:80/a").href).toBe("http://example.com/a");
  });

  it.each([
    ["ftp://example.com/x", "invalid_url"],
    ["file:///etc/passwd", "invalid_url"],
    ["javascript:alert(1)", "invalid_url"],
    ["data:text/html,hi", "invalid_url"],
    ["not a url", "invalid_url"],
    ["", "invalid_url"],
    [`https://example.com/${"a".repeat(3000)}`, "invalid_url"],
  ])("rejects invalid %s", (u, r) => expect(reason(() => validateUrl(u))).toBe(r));

  it.each([
    "http://localhost/",
    "http://LOCALHOST./",
    "http://foo.localhost/",
    "http://127.0.0.1/",
    "http://2130706433/", // decimal 127.0.0.1
    "http://0x7f.1/", // hex shorthand
    "http://017700000001/", // octal
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://10.0.0.5/",
    "http://192.168.0.1/admin",
    "http://intranet/",
    "http://printer.local/",
    "https://example.com:8443/",
    "http://example.com:22/",
    "https://user:pass@example.com/",
  ])("blocks unsafe destination %s", (u) => {
    expect(reason(() => validateUrl(u))).toMatch(/blocked_destination|invalid_url/);
  });
});

describe("pickSafeAddress (DNS answers)", () => {
  it("returns the first address when all are public", () => {
    expect(pickSafeAddress(["93.184.216.34", "8.8.8.8"])).toBe("93.184.216.34");
  });
  it("rejects a mixed answer (rebinding / poisoning)", () => {
    expect(() => pickSafeAddress(["93.184.216.34", "127.0.0.1"])).toThrow(UrlRejectedError);
  });
  it("rejects an empty answer", () => {
    expect(() => pickSafeAddress([])).toThrow(UrlRejectedError);
  });
});
