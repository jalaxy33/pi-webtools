import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";

async function withConfig(value: unknown, run: (path: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp("/tmp/pi-webtools-config-");
	const path = join(dir, "webtools.json");
	await writeFile(path, JSON.stringify(value));
	try {
		await run(path);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

test("parses network, auth, and pdf fields", async () => {
	process.env.PI_WEBTOOLS_TEST_TOKEN = "secret";
	await withConfig({
		network: { proxy: "http://127.0.0.1:7890", noProxy: ["localhost"], transport: "curl" },
		auth: {
			work: {
				hosts: ["docs.example.com"],
				headers: { Authorization: "Bearer $PI_WEBTOOLS_TEST_TOKEN" },
				cache: "session",
			},
		},
		pdf: {
			maxPages: 20,
			provider: "command",
			command: ["pdftotext", "{input}", "{outputFile}"],
			commandOutput: "file",
			ocr: "fallback",
			ocrPurpose: "rich_layout_recognition",
			ocrTimeoutSeconds: 90,
		},
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.network.proxy).toBe("http://127.0.0.1:7890");
		expect(config.network.transport).toBe("curl");
		expect(config.auth.work?.headers.Authorization).toBe("Bearer secret");
		expect(config.auth.work?.cache).toBe("session");
		expect(config.pdf.provider).toBe("command");
		expect(config.pdf.maxPages).toBe(20);
		expect(config.pdf.command).toEqual(["pdftotext", "{input}", "{outputFile}"]);
		expect(config.pdf.ocr).toBe("fallback");
		expect(config.pdf.ocrPurpose).toBe("rich_layout_recognition");
		expect(config.pdf.ocrTimeoutSeconds).toBe(90);
	});
	delete process.env.PI_WEBTOOLS_TEST_TOKEN;
});

test("rejects an unknown top-level key", async () => {
	await withConfig({ nope: true }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/unknown key/);
	});
});

test("rejects an auth header that expands to nothing", async () => {
	await withConfig({
		auth: { work: { hosts: ["docs.example.com"], headers: { Authorization: "$PI_WEBTOOLS_MISSING_TOKEN" } } },
	}, async (path) => {
		expect(() => loadConfig(path)).toThrow(/empty value/);
	});
});

test("rejects invalid PDF OCR settings", async () => {
	await withConfig({ pdf: { ocr: "sometimes" } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/pdf.ocr/);
	});
	await withConfig({ pdf: { ocrPurpose: "unknown" } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/pdf.ocrPurpose/);
	});
});

test("rejects invalid network and PDF settings", async () => {
	for (const value of [
		{ network: { proxy: "ftp://127.0.0.1:21" } },
		{ network: { transport: "magic" } },
		{ pdf: { provider: "magic" } },
		{ pdf: { provider: "command" } },
		{ pdf: { commandOutput: "magic" } },
	]) {
		await withConfig(value, async (path) => {
			expect(() => loadConfig(path)).toThrow();
		});
	}
});

test("rejects invalid or all-address SSRF ranges", async () => {
	for (const range of ["not-a-range", "0.0.0.0/0", "::/0"]) {
		await withConfig({ ssrf: { allowRanges: [range] } }, async (path) => {
			expect(() => loadConfig(path)).toThrow(/ssrf.allowRanges/);
		});
	}
});
