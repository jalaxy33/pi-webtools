import http from "node:http";
import { test } from "node:test";
import { expect } from "./expect.ts";
import { defaults } from "../src/platform/config.ts";
import type { ResolvedBackend } from "../src/platform/backends.ts";
import { callRemote } from "../src/backends/index.ts";

function commandBackend(script: string): ResolvedBackend {
	return {
		name: "cmd",
		adapter: "command",
		capabilities: ["search"],
		command: { argv: [process.execPath, "-e", script], provides: ["search"], paged: false },
	};
}

test("command backends report timeouts, exits, and invalid JSON", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-protocol-test";
	await expect(callRemote(commandBackend("setTimeout(() => {}, 5000)"), "search", {}, config, { timeoutSeconds: 1 }))
		.rejects.toThrow(/timed out/);
	await expect(callRemote(commandBackend("process.stderr.write('boom'); process.exit(2)"), "search", {}, config, { timeoutSeconds: 5 }))
		.rejects.toThrow(/boom/);
	await expect(callRemote(commandBackend("console.log('not json')"), "search", {}, config, { timeoutSeconds: 5 }))
		.rejects.toThrow(/invalid JSON/);
});

test("http backends default to Bearer auth and send multipart documents", async () => {
	let searchAuth = "";
	let documentType = "";
	let documentBody = "";
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk: Buffer) => (body += chunk.toString("latin1")));
		req.on("end", () => {
			if (req.url === "/search") {
				searchAuth = String(req.headers.authorization ?? "");
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ results: [{ title: "ok", url: "https://example.com", snippet: "ok" }] }));
				return;
			}
			if (req.url === "/documents") {
				documentType = String(req.headers["content-type"] ?? "");
				documentBody = body;
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ pages: [{ text: "page one" }] }));
				return;
			}
			res.writeHead(500, { "content-type": "text/plain" });
			res.end("server exploded");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	const baseUrl = `http://127.0.0.1:${port}`;
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-protocol-test";
	try {
		const search: ResolvedBackend = {
			name: "remote",
			adapter: "http",
			apiKey: "secret",
			baseUrl,
			configuredBaseUrl: true,
			http: { provides: ["search"] },
			capabilities: ["search"],
		};
		const result = await callRemote(search, "search", { query: "q" }, config, { timeoutSeconds: 5 });
		expect(searchAuth).toBe("Bearer secret");
		expect((result as { results: unknown[] }).results).toHaveLength(1);

		const documents: ResolvedBackend = {
			name: "docs",
			adapter: "http",
			baseUrl,
			configuredBaseUrl: true,
			http: { provides: ["documents"], formats: ["pdf"], paged: true },
			capabilities: ["documents"],
			documents: { formats: ["pdf"], paged: true },
		};
		const pages = await callRemote(documents, "documents", { filename: "a.pdf", mimeType: "application/pdf", output: "text", maxPages: 2 }, config, {
			timeoutSeconds: 5,
			file: { bytes: new Uint8Array([1, 2, 3]), filename: "a.pdf", mimeType: "application/pdf" },
		});
		expect(documentType).toStartWith("multipart/form-data");
		expect(documentBody).toContain('name="protocol"');
		expect(documentBody).toContain('name="file"');
		expect((pages as { pages: { text: string }[] }).pages[0]?.text).toBe("page one");

		const bad: ResolvedBackend = {
			name: "bad",
			adapter: "http",
			baseUrl,
			configuredBaseUrl: true,
			http: { provides: ["search"], paths: { search: "/missing" } },
			capabilities: ["search"],
		};
		await expect(callRemote(bad, "search", {}, config, { timeoutSeconds: 5 })).rejects.toThrow(/error 500/);
	} finally {
		server.close();
	}
});
