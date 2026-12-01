import { test } from "node:test";
import { expect } from "./expect.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig, defaults } from "../src/platform/config.ts";

async function withConfig(value: unknown, run: (path: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp("/tmp/pi-web-tools-config-");
	const path = join(dir, "webtools.json");
	await writeFile(path, JSON.stringify(value));
	try {
		await run(path);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

test("parses network, auth, and documents fields", async () => {
	process.env.PI_WEB_TOOLS_TEST_TOKEN = "secret";
	await withConfig({
		network: { proxy: "http://127.0.0.1:7890", noProxy: ["localhost"], transport: "curl", ssrf: { allowRanges: ["198.18.0.0/15"] } },
		fetch: {
			auth: {
				work: {
					hosts: ["docs.example.com"],
					headers: { Authorization: "Bearer $PI_WEB_TOOLS_TEST_TOKEN" },
					cache: "session",
				},
			},
		},
		documents: {
			maxPages: 20,
			maxContentChars: 500000,
			unhandled: "error",
			extractors: [
				{ backend: "unpdf" },
				{ backend: "deepseek", formats: ["pdf"], output: "layout", maxPages: 10, timeoutSeconds: 90 },
			],
		},
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.network.proxy).toBe("http://127.0.0.1:7890");
		expect(config.network.transport).toBe("curl");
		expect(config.network.ssrf.allowRanges).toEqual(["198.18.0.0/15"]);
		expect(config.fetch.auth.work?.headers.Authorization).toBe("Bearer secret");
		expect(config.fetch.auth.work?.cache).toBe("session");
		expect(config.documents.maxPages).toBe(20);
		expect(config.documents.maxContentChars).toBe(500000);
		expect(config.documents.unhandled).toBe("error");
		expect(config.documents.extractors).toEqual([
			{ backend: "unpdf" },
			{ backend: "deepseek", formats: ["pdf"], output: "layout", maxPages: 10, timeoutSeconds: 90 },
		]);
	});
	delete process.env.PI_WEB_TOOLS_TEST_TOKEN;
});

test("allows $schema and defaults", async () => {
	await withConfig({ $schema: "https://example.com/schema.json" }, async (path) => {
		const config = loadConfig(path);
		expect(config.maxInlineContentChars).toBe(30000);
		expect(config.maxContentChars).toBe(2000000);
		expect(config.search.engines).toEqual([]);
		expect(config.fetch.backends).toEqual(["local", "jina", "firecrawl"]);
		expect(config.repos.backends).toEqual(["git"]);
		expect(config.documents.extractors).toEqual([{ backend: "unpdf" }]);
	});
});

test("rejects unknown and legacy keys", async () => {
	for (const value of [
		{ nope: true },
		{ credentials: {} },
		{ providers: {} },
		{ github: {} },
		{ pdf: {} },
		{ auth: {} },
		{ ssrf: {} },
		{ search: { auto: true } },
		{ search: { providers: ["tavily"] } },
		{ fetch: { fallbacks: ["jina"] } },
		{ fetch: { providers: ["jina"] } },
		{ documents: { ocr: "fallback" } },
		{ documents: { local: "unpdf" } },
		{ documents: { images: "ocr" } },
	]) {
		await withConfig(value, async (path) => {
			expect(() => loadConfig(path)).toThrow(/unknown key/);
		});
	}
});

test("rejects an unset environment variable", async () => {
	await withConfig({
		fetch: { auth: { work: { hosts: ["docs.example.com"], headers: { Authorization: "$PI_WEB_TOOLS_MISSING_TOKEN" } } } },
	}, async (path) => {
		expect(() => loadConfig(path)).toThrow(/unset environment variable/);
	});
});

test("does not expand command arguments or user agents", async () => {
	process.env.PI_WEB_TOOLS_TEST_TOKEN = "secret";
	await withConfig({
		backends: {
			cmd: { command: { argv: ["echo", "$PI_WEB_TOOLS_TEST_TOKEN"], provides: ["search"] } },
		},
		fetch: { userAgent: "$PI_WEB_TOOLS_TEST_TOKEN" },
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.backends.cmd?.command?.argv[1]).toBe("$PI_WEB_TOOLS_TEST_TOKEN");
		expect(config.fetch.userAgent).toBe("$PI_WEB_TOOLS_TEST_TOKEN");
	});
	delete process.env.PI_WEB_TOOLS_TEST_TOKEN;
});

test("parses the four backend forms", async () => {
	process.env.PI_WEB_TOOLS_TEST_KEY = "key";
	await withConfig({
		backends: {
			tavily: { apiKey: "$PI_WEB_TOOLS_TEST_KEY" },
			"local-firecrawl": { inherit: "firecrawl", baseUrl: "http://127.0.0.1:3002" },
			"internal-search": {
				command: { argv: ["/bin/true"], provides: ["search"], paged: false },
			},
			"remote-fetch": {
				apiKey: "remote",
				baseUrl: "https://remote.example",
				http: {
					provides: ["fetch"],
					paths: { fetch: "/v1/read" },
					auth: { header: "X-API-Key", value: "{{apiKey}}" },
					headers: { Accept: "application/json" },
				},
			},
		},
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.backends.tavily?.apiKey).toBe("key");
		expect(config.backends["local-firecrawl"]?.adapter).toBe("firecrawl");
		expect(config.backends["local-firecrawl"]?.baseUrl).toBe("http://127.0.0.1:3002");
		expect(config.backends["internal-search"]?.adapter).toBe("command");
		expect(config.backends["internal-search"]?.capabilities).toEqual(["search"]);
		expect(config.backends["remote-fetch"]?.http?.auth?.value).toBe("{{apiKey}}");
	});
	delete process.env.PI_WEB_TOOLS_TEST_KEY;
});

test("validates backend capabilities and references", async () => {
	for (const value of [
		{ fetch: { backends: ["unpdf"] } },
		{ search: { engines: ["unpdf"] } },
		{ repos: { backends: ["tavily"] } },
		{ documents: { extractors: [{ backend: "tavily" }] } },
		{ search: { engines: ["nope"] } },
		{ backends: { a: { command: { argv: ["x"], provides: ["documents"] } } } },
		{ backends: { a: { command: { argv: ["x"], provides: ["repos"] } } } },
		{ backends: { a: { command: { argv: ["x"], provides: ["search"], paged: true } } } },
		{ backends: { a: { command: { argv: ["x"], provides: ["search"], formats: ["pdf"] } } } },
		{ backends: { a: { command: { argv: ["x"], provides: ["search"], hosts: ["github.com"] } } } },
		{ backends: { a: { http: { provides: ["fetch"] } } } },
		{ backends: { a: { inherit: "b" }, b: { inherit: "a" } } },
	]) {
		await withConfig(value, async (path) => {
			expect(() => loadConfig(path)).toThrow();
		});
	}
});

test("validates http auth placeholders", async () => {
	for (const auth of [
		{ header: "Authorization", value: "Bearer" },
		{ header: "Authorization", value: "{{apiKey}} {{apiKey}}" },
		{ header: "Authorization", value: "Bearer {{other}}" },
		{ header: "Bad Header", value: "{{apiKey}}" },
	]) {
		await withConfig({
			backends: {
				a: { apiKey: "x", baseUrl: "https://example.com", http: { provides: ["search"], auth } },
			},
		}, async (path) => {
			expect(() => loadConfig(path)).toThrow(/auth/);
		});
	}
});

test("parses search fields", async () => {
	await withConfig({
		search: { enabled: false, engines: ["tavily", "firecrawl"], multiEngine: true, numResults: 8, maxSnippetChars: 300 },
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.search.enabled).toBe(false);
		expect(config.search.engines).toEqual(["tavily", "firecrawl"]);
		expect(config.search.multiEngine).toBe(true);
		expect(config.search.numResults).toBe(8);
		expect(config.search.maxSnippetChars).toBe(300);
	});
	for (const engines of [["tavily", "tavily"], ["nope"]]) {
		await withConfig({ search: { engines } }, async (path) => {
			expect(() => loadConfig(path)).toThrow(/search.engines/);
		});
	}
});

test("parses repos and mirrors", async () => {
	await withConfig({
		repos: {
			enabled: false,
			backends: ["git"],
			refreshHours: 12,
			mirrors: {
				"github.com": [
					"https://mirror.example",
					"https://proxy.example/https://github.com/{{namespace}}/{{repo}}.git",
				],
			},
		},
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.repos.enabled).toBe(false);
		expect(config.repos.backends).toEqual(["git"]);
		expect(config.repos.refreshHours).toBe(12);
		expect(config.repos.mirrors["github.com"]).toHaveLength(2);
	});
	for (const mirror of ["https://x/{{oops}}", "https://x/{{namespace}}"]) {
		await withConfig({ repos: { mirrors: { "github.com": mirror } } }, async (path) => {
			expect(() => loadConfig(path)).toThrow(/placeholder|must use/);
		});
	}
});

test("rejects maxPages without a paged extractor", async () => {
	await withConfig({
		backends: { cmd: { command: { argv: ["x"], provides: ["documents"], formats: ["pdf"], paged: false } } },
		documents: { maxPages: 10, extractors: [{ backend: "cmd" }] },
	}, async (path) => {
		expect(() => loadConfig(path)).toThrow(/paged/);
	});
});

test("rejects invalid network and cache settings", async () => {
	for (const value of [
		{ network: { proxy: "ftp://127.0.0.1:21" } },
		{ network: { transport: "magic" } },
		{ network: { ssrf: { allowRanges: ["0.0.0.0/0"] } } },
		{ cache: { maxMB: 1 } },
		{ cache: { retainHours: 0 } },
	]) {
		await withConfig(value, async (path) => {
			expect(() => loadConfig(path)).toThrow();
		});
	}
});

test("defaults use a temporary cache directory", () => {
	const config = defaults();
	expect(config.cache.dir).toContain("pi-web-tools");
	expect(config.cache.maxMB).toBe(2048);
});

test("supports $$ escapes, zero cache limit, and rejects a non-string schema", async () => {
	process.env.PI_WEB_TOOLS_TEST_TOKEN = "secret";
	await withConfig({
		$schema: "https://example.com/schema.json",
		fetch: { auth: { work: { hosts: ["docs.example.com"], headers: { Authorization: "Bearer $$TOKEN" } } } },
		cache: { maxMB: 0 },
	}, async (path) => {
		const config = loadConfig(path);
		expect(config.fetch.auth.work?.headers.Authorization).toBe("Bearer $TOKEN");
		expect(config.cache.maxMB).toBe(0);
	});
	await withConfig({ $schema: 1 }, async (path) => {
		expect(() => loadConfig(path)).toThrow(/\$schema/);
	});
	delete process.env.PI_WEB_TOOLS_TEST_TOKEN;
});

test("rejects http auth without an apiKey", async () => {
	await withConfig({
		backends: {
			a: {
				baseUrl: "https://example.com",
				http: { provides: ["search"], auth: { header: "Authorization", value: "Bearer {{apiKey}}" } },
			},
		},
	}, async (path) => {
		expect(() => loadConfig(path)).toThrow(/needs apiKey/);
	});
});
