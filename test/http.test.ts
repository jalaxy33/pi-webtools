import { test } from "node:test";
import { expect } from "./expect.ts";
import { defaults } from "../src/platform/config.ts";
import { assertUrlAllowed } from "../src/platform/net.ts";

test("blocks loopback addresses", async () => {
	await expect(assertUrlAllowed(new URL("http://127.0.0.1/"), defaults())).rejects.toThrow(/non-public/);
	await expect(assertUrlAllowed(new URL("http://[::1]/"), defaults())).rejects.toThrow(/non-public/);
});

test("blocks private and reserved addresses by default", async () => {
	await expect(assertUrlAllowed(new URL("http://10.0.0.1/"), defaults())).rejects.toThrow(/non-public/);
	await expect(assertUrlAllowed(new URL("http://198.18.0.1/"), defaults())).rejects.toThrow(/non-public/);
});

test("allows a configured range", async () => {
	const config = defaults();
	config.network.ssrf.allowRanges = ["198.18.0.0/15"];
	await expect(assertUrlAllowed(new URL("http://198.18.0.1/"), config)).resolves.toBeUndefined();
});

test("rejects non-http schemes", async () => {
	await expect(assertUrlAllowed(new URL("file:///etc/passwd"), defaults())).rejects.toThrow(/scheme/);
});

test("rejects URLs with credentials", async () => {
	await expect(assertUrlAllowed(new URL("https://user:pass@example.com/"), defaults())).rejects.toThrow(/credentials/);
});
