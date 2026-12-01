import { test } from "node:test";
import { expect } from "./expect.ts";
import { testDir } from "./paths.ts";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defaults } from "../src/platform/config.ts";
import { fetchOne } from "../src/fetch/index.ts";

async function withHarness(run: (options: { baseUrl: string; ocrCalls: () => number }) => Promise<void>): Promise<void> {
	const pdf = await readFile(join(testDir, "fixtures", "scanned.pdf"));
	let calls = 0;
	const server = http.createServer((req, res) => {
		if (req.url === "/scanned.pdf") {
			res.writeHead(200, { "content-type": "application/pdf", "content-length": String(pdf.length) });
			res.end(pdf);
			return;
		}
		if (req.url === "/v1/tools/ocr") {
			calls++;
			req.resume();
			req.on("end", () => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ page_count: 1, pages: [{ index: 0, text: "Scanned text", finish_reason: "stop" }] }));
			});
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	try {
		await run({ baseUrl: `http://127.0.0.1:${port}`, ocrCalls: () => calls });
	} finally {
		server.close();
	}
}

function config(baseUrl: string, ocr: "off" | "fallback" | "always") {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-test-cache";
	config.network.proxy = "";
	config.network.ssrf.allowRanges = ["127.0.0.1/32"];
	config.fetch.backends = ["local"];
	config.backends.deepseek!.apiKey = "test-key";
	config.backends.deepseek!.baseUrl = baseUrl;
	config.backends.deepseek!.configuredBaseUrl = true;
	config.documents.extractors = ocr === "off"
		? [{ backend: "unpdf" }]
		: ocr === "fallback"
			? [{ backend: "unpdf" }, { backend: "deepseek" }]
			: [{ backend: "deepseek" }, { backend: "unpdf" }];
	return config;
}

test("does not call OCR when there is no OCR extractor", async () => {
	await withHarness(async ({ baseUrl, ocrCalls }) => {
		const result = await fetchOne(`${baseUrl}/scanned.pdf`, "readable", config(baseUrl, "off"));
		expect(result.error).toContain("No text extracted from pdf");
		expect(ocrCalls()).toBe(0);
	});
});

test("falls back to OCR after local extraction finds no text", async () => {
	await withHarness(async ({ baseUrl, ocrCalls }) => {
		const result = await fetchOne(`${baseUrl}/scanned.pdf`, "readable", config(baseUrl, "fallback"));
		expect(result.error).toBeNull();
		expect(result.content).toContain("Scanned text");
		expect(ocrCalls()).toBe(1);
	});
});

test("runs OCR first when it is the first extractor", async () => {
	await withHarness(async ({ baseUrl, ocrCalls }) => {
		const result = await fetchOne(`${baseUrl}/scanned.pdf`, "readable", config(baseUrl, "always"));
		expect(result.error).toBeNull();
		expect(result.content).toContain("Scanned text");
		expect(ocrCalls()).toBe(1);
	});
});
