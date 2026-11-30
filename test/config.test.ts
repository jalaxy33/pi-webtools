import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../src/platform/config.ts";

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

test("parses network, auth, and documents fields", async () => {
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
		expect(config.documents.local).toBe("command");
		expect(config.documents.maxPages).toBe(20);
		expect(config.documents.command).toEqual(["pdftotext", "{input}", "{outputFile}"]);
		expect(config.documents.ocr.mode).toBe("fallback");
		expect(config.documents.ocr.purpose).toBe("rich_layout_recognition");
		expect(config.documents.ocr.timeoutSeconds).toBe(90);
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

test("rejects invalid document OCR settings", async () => {
	await withConfig({ pdf: { ocr: "sometimes" } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/pdf.ocr/);
	});
	await withConfig({ pdf: { ocrPurpose: "unknown" } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/pdf.ocrPurpose/);
	});
});

test("rejects invalid network and document settings", async () => {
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

test("rejects images ocr while OCR is off", async () => {
	await withConfig({ documents: { images: "ocr" } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/images/);
	});
});

test("parses documents with an OCR object", async () => {
	await withConfig({
		documents: {
			maxMB: 30,
			maxPages: 40,
			images: "ocr",
			ocr: { backend: "deepseek", mode: "always", purpose: "rich_layout_recognition", timeoutSeconds: 120 },
		},
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.documents.maxMB).toBe(30);
		expect(config.documents.maxPages).toBe(40);
		expect(config.documents.images).toBe("ocr");
		expect(config.documents.ocr).toEqual({ backend: "deepseek", mode: "always", purpose: "rich_layout_recognition", timeoutSeconds: 120 });
	});
});

test("parses and validates search.engines and auto", async () => {
	await withConfig({ search: { engines: ["tavily", "firecrawl"] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.engines).toEqual(["tavily", "firecrawl"]);
		expect(config.auto).toBe(false);
	});
	await withConfig({ search: { engines: ["tavily"], auto: true } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.engines).toEqual(["tavily"]);
		expect(config.auto).toBe(true);
	});
	for (const engines of [["tavily", "tavily"], ["nope"], ["auto"]]) {
		await withConfig({ search: { engines } }, async (path) => {
			expect(() => loadConfig(path)).toThrow(/search.engines/);
		});
	}
});

test("maps legacy search providers to engines and auto", async () => {
	await withConfig({ search: { providers: [] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.auto).toBe(true);
		expect(config.engines).toEqual([]);
	});
	await withConfig({ search: { providers: ["auto", "tavily"] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.auto).toBe(true);
		expect(config.engines).toEqual(["tavily"]);
	});
	await withConfig({ search: { providers: ["tavily", "firecrawl"] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.auto).toBe(false);
		expect(config.engines).toEqual(["tavily", "firecrawl"]);
	});
});

test("maps legacy search provider and fallback to engines and auto", async () => {
	await withConfig({ search: { provider: "auto", fallback: ["tavily"] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.auto).toBe(true);
		expect(config.engines).toEqual(["tavily"]);
	});
	await withConfig({ search: { provider: "exa", fallback: ["tavily"] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.auto).toBe(false);
		expect(config.engines).toEqual(["exa", "tavily"]);
	});
	await withConfig({ search: { fallback: ["tavily"] } }, async (path) => {
		const config = loadConfig(path).search;
		expect(config.auto).toBe(true);
		expect(config.engines).toEqual(["tavily"]);
	});
});

test("rejects mixing new and legacy search fields", async () => {
	await withConfig({ search: { providers: ["tavily"], provider: "exa" } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/cannot be combined/);
	});
	await withConfig({ search: { engines: ["tavily"], providers: ["exa"] } }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/cannot be combined/);
	});
});

test("parses repos settings and the legacy github alias", async () => {
	await withConfig({ repos: { enabled: false, timeoutSeconds: 30, refreshHours: 12 } }, async (path) => {
		const config = loadConfig(path);
		expect(config.repos).toEqual({ enabled: false, timeoutSeconds: 30, refreshHours: 12 });
	});
	await withConfig({ github: { enabled: false, timeoutSeconds: 40, refreshHours: 24 } }, async (path) => {
		expect(loadConfig(path).repos).toEqual({ enabled: false, timeoutSeconds: 40, refreshHours: 24 });
	});
});

test("parses credentials and fetch fallbacks, including legacy names", async () => {
	await withConfig({
		credentials: { firecrawl: { baseUrl: "http://127.0.0.1:3002" } },
		fetch: { fallbacks: ["jina", "firecrawl"] },
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.credentials.firecrawl).toEqual({ baseUrl: "http://127.0.0.1:3002" });
		expect(config.fetch.fallbacks).toEqual(["jina", "firecrawl"]);
	});
	await withConfig({ providers: { tavily: { apiKey: "x" } } }, async (path) => {
		expect(loadConfig(path).credentials.tavily).toEqual({ apiKey: "x" });
	});
	await withConfig({ fetch: { providers: ["http", "jina", "firecrawl"] } }, async (path) => {
		expect(loadConfig(path).fetch.fallbacks).toEqual(["jina", "firecrawl"]);
	});
	await withConfig({ fetch: { fallbacks: [] } }, async (path) => {
		expect(loadConfig(path).fetch.fallbacks).toEqual([]);
	});
	await withConfig({ documents: { ocr: { provider: "deepseek" } } }, async (path) => {
		expect(loadConfig(path).documents.ocr.backend).toBe("deepseek");
	});
});
