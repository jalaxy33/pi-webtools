import { test } from "node:test";
import { expect } from "./expect.ts";
import { normalizeUrl } from "../src/shared/url.ts";

test("normalizes bare hosts and preserves explicit schemes", () => {
	expect(normalizeUrl("example.com")).toBe("https://example.com");
	expect(normalizeUrl("example.com:8080/path")).toBe("https://example.com:8080/path");
	expect(normalizeUrl("//example.com/path")).toBe("https://example.com/path");
	expect(normalizeUrl("mailto:user@example.com")).toBe("mailto:user@example.com");
	expect(normalizeUrl("ftp://example.com/file")).toBe("ftp://example.com/file");
});
