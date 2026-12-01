import { test } from "node:test";
import { expect } from "./expect.ts";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../src/platform/config.ts";
import { searchWeb } from "../src/search/index.ts";
import { fetchOne } from "../src/fetch/index.ts";

test("uses a custom HTTP backend for search and fetch", async () => {
	const seen: string[] = [];
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk: Buffer) => (body += chunk.toString()));
		req.on("end", () => {
			seen.push(`${req.url} ${req.headers["x-api-key"] ?? ""}`);
			const envelope = JSON.parse(body) as { protocol: string; feature: string; request: { query?: string; url?: string } };
			expect(envelope.protocol).toBe("pi-web-tools/1");
			res.writeHead(200, { "content-type": "application/json" });
			if (envelope.feature === "search") {
				res.end(JSON.stringify({ results: [{ title: envelope.request.query, url: "https://result.example/a", snippet: "ok" }] }));
			} else {
				res.end(JSON.stringify({ title: "page", content: `read ${envelope.request.url}` }));
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	const dir = await mkdtemp("/tmp/pi-web-tools-http-backend-");
	const path = join(dir, "webtools.json");
	await writeFile(path, JSON.stringify({
		backends: {
			remote: {
				apiKey: "secret-key",
				baseUrl: `http://127.0.0.1:${port}`,
				http: {
					provides: ["search", "fetch"],
					auth: { header: "X-API-Key", value: "{{apiKey}}" },
				},
			},
		},
		search: { engines: ["remote"] },
		fetch: { backends: ["remote"] },
		network: { ssrf: { allowRanges: ["198.18.0.0/15"] } },
		cache: { dir: join(dir, "cache") },
	}));
	try {
		const config = loadConfig(path);
		const [search] = await searchWeb(["hello"], {}, config);
		expect(search!.providers).toEqual(["remote"]);
		expect(search!.results[0]?.title).toBe("hello");
		const page = await fetchOne("https://1.1.1.1/page", "readable", config);
		expect(page.error).toBeNull();
		expect(page.content).toBe("read https://1.1.1.1/page");
		expect(seen).toEqual(["/search secret-key", "/fetch secret-key"]);
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("uses a custom HTTP repo backend", async () => {
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk: Buffer) => (body += chunk.toString()));
		req.on("end", () => {
			const envelope = JSON.parse(body) as { feature: string; request: { url: string } };
			expect(envelope.feature).toBe("repos");
			expect(envelope.request.url).toBe("https://example.com/owner/repo");
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ title: "repo", content: "repo body" }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	const dir = await mkdtemp("/tmp/pi-web-tools-repo-backend-");
	const path = join(dir, "webtools.json");
	await writeFile(path, JSON.stringify({
		backends: {
			remote: {
				baseUrl: `http://127.0.0.1:${port}`,
				http: { provides: ["repos"], hosts: ["example.com"], paths: { repos: "/repos" } },
			},
		},
		repos: { backends: ["remote"] },
		network: { ssrf: { allowRanges: ["198.18.0.0/15"] } },
		cache: { dir: join(dir, "cache") },
	}));
	try {
		const result = await fetchOne("https://example.com/owner/repo", "readable", loadConfig(path));
		expect(result.error).toBeNull();
		expect(result.content).toBe("repo body");
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});
