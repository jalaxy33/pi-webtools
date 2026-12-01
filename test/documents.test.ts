import { test } from "node:test";
import { expect } from "./expect.ts";
import { testDir } from "./paths.ts";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defaults } from "../src/platform/config.ts";
import { detectDocument } from "../src/documents/detect.ts";
import { extractDocument } from "../src/documents/index.ts";
import { fetchOne } from "../src/fetch/index.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

test("detects the document formats from content type, extension, and magic", () => {
	expect(detectDocument("https://x/a.pdf", "application/pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))?.kind).toBe("pdf");
	expect(detectDocument("https://x/a.docx", DOCX_MIME, zip)?.kind).toBe("docx");
	expect(detectDocument("https://x/a.pptx", "application/octet-stream", zip)?.kind).toBe("pptx");
	expect(detectDocument("https://x/a.bin", "application/octet-stream", zip)).toBeNull();
	expect(detectDocument("https://x/a.xlsx", XLSX_MIME, zip)?.kind).toBe("xlsx");
	expect(detectDocument("https://x/a.epub", "application/epub+zip", zip)?.kind).toBe("epub");
	expect(detectDocument("https://x/a.doc", "application/msword", ole)?.kind).toBe("doc");
	expect(detectDocument("https://x/a.ppt", "application/vnd.ms-powerpoint", ole)?.kind).toBe("ppt");
	const mobi = new Uint8Array(80);
	mobi.set(Buffer.from("BOOKMOBI"), 60);
	expect(detectDocument("https://x/a.mobi", "application/octet-stream", mobi)?.kind).toBe("mobi");
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	expect(detectDocument("https://x/a.bin", "application/octet-stream", png)).toMatchObject({ kind: "image", mimeType: "image/png", extension: "png" });
});

async function withServer(
	routes: Record<string, { body: Buffer | Uint8Array; type: string }>,
	run: (baseUrl: string) => Promise<void>,
): Promise<void> {
	const server = http.createServer((req, res) => {
		if (req.url === "/v1/tools/ocr") {
			req.resume();
			req.on("end", () => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ page_count: 1, pages: [{ index: 0, text: "document text", finish_reason: "stop" }] }));
			});
			return;
		}
		const route = req.url ? routes[req.url] : undefined;
		if (!route) { res.writeHead(404); res.end(); return; }
		res.writeHead(200, { "content-type": route.type, "content-length": String(route.body.length) });
		res.end(route.body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	try {
		await run(`http://127.0.0.1:${port}`);
	} finally {
		server.close();
	}
}

function config(baseUrl: string) {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-test-cache";
	config.network.proxy = "";
	config.network.ssrf.allowRanges = ["127.0.0.1/32"];
	config.fetch.backends = ["local"];
	config.backends.deepseek!.apiKey = "test-key";
	config.backends.deepseek!.baseUrl = baseUrl;
	config.backends.deepseek!.configuredBaseUrl = true;
	config.documents.extractors = [{ backend: "deepseek" }];
	return config;
}

function useCommand(config: ReturnType<typeof defaults>, argv: string[]): void {
	config.backends["test-docx"] = {
		name: "test-docx",
		adapter: "command",
		capabilities: ["documents"],
		command: { argv, provides: ["documents"], formats: ["docx"], paged: false },
		documents: { formats: ["docx"], paged: false },
	};
	config.documents.extractors = [{ backend: "test-docx" }];
}

test("extracts DOCX through OCR and caches the original file", async () => {
	const docx = await readFile(join(testDir, "fixtures", "sample.docx"));
	await withServer({ "/sample.docx": { body: docx, type: DOCX_MIME } }, async (baseUrl) => {
		const result = await fetchOne(`${baseUrl}/sample.docx`, "readable", config(baseUrl));
		expect(result.error).toBeNull();
		expect(result.content).toContain("document text");
		expect(result.sourcePath).toEndWith(".docx");
		expect(result.cachePath).toEndWith(".md");
	});
});

test("runs a command backend for a non-PDF document", async () => {
	const docx = await readFile(join(testDir, "fixtures", "sample.docx"));
	await withServer({ "/sample.docx": { body: docx, type: DOCX_MIME } }, async (baseUrl) => {
		const c = config(baseUrl);
		useCommand(c, [
			process.execPath,
			"-e",
			"let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const r=JSON.parse(s).request;console.log(JSON.stringify({text:r.mimeType}))})",
		]);
		const result = await fetchOne(`${baseUrl}/sample.docx`, "readable", c);
		expect(result.error).toBeNull();
		expect(result.content).toBe(DOCX_MIME);
	});
});

test("enforces documents.maxMB even when fetch.maxBytes is larger", async () => {
	const pdf = await readFile(join(testDir, "fixtures", "sample.pdf"));
	const large = Buffer.concat([pdf, Buffer.alloc(2 * 1024 * 1024, 0x25)]);
	await withServer({ "/large.pdf": { body: large, type: "application/pdf" } }, async (baseUrl) => {
		const c = config(baseUrl);
		c.fetch.maxBytes = 5 * 1024 * 1024;
		c.documents.maxMB = 1;
		const result = await fetchOne(`${baseUrl}/large.pdf`, "readable", c);
		expect(result.error).toContain("too large");
	});
});

test("reports formats without an extractor", async () => {
	const xlsx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
	await withServer({ "/a.xlsx": { body: xlsx, type: XLSX_MIME } }, async (baseUrl) => {
		const c = config(baseUrl);
		c.documents.unhandled = "error";
		const result = await fetchOne(`${baseUrl}/a.xlsx`, "readable", c);
		expect(result.error).toContain("No extractor supports xlsx");
	});
});

test("OCRs images when an extractor supports images", async () => {
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
	await withServer({ "/a.png": { body: png, type: "image/png" } }, async (baseUrl) => {
		const result = await fetchOne(`${baseUrl}/a.png`, "readable", config(baseUrl));
		expect(result.error).toBeNull();
		expect(result.content).toContain("document text");
		expect(result.sourcePath).toEndWith(".png");
	});
});

test("treats text and HTML extensions as text when the server mislabels them", async () => {
	await withServer({
		"/a.md": { body: Buffer.from("# hello\n\nbody"), type: "application/octet-stream" },
		"/a.html": { body: Buffer.from(`<html><head><title>Doc</title></head><body><article><h1>Doc</h1><p>${"text ".repeat(80)}</p></article></body></html>`), type: "application/octet-stream" },
	}, async (baseUrl) => {
		const c = config(baseUrl);
		const markdown = await fetchOne(`${baseUrl}/a.md`, "readable", c);
		expect(markdown.error).toBeNull();
		expect(markdown.content).toContain("# hello");
		const html = await fetchOne(`${baseUrl}/a.html`, "readable", c);
		expect(html.error).toBeNull();
		expect(`${html.title} ${html.content}`).toContain("Doc");
	});
});


function documentBackend(config: ReturnType<typeof defaults>, name: string, formats: ("docx")[], paged: boolean, script: string) {
	config.backends[name] = {
		name,
		adapter: "command",
		capabilities: ["documents"],
		command: { argv: [process.execPath, "-e", script], provides: ["documents"], formats, paged },
		documents: { formats, paged },
	};
	return { backend: name };
}

test("caps extracted text at maxContentChars", async () => {
	const c = config("http://127.0.0.1:1");
	c.documents.maxContentChars = 10000;
	c.documents.extractors = [documentBackend(c, "long", ["docx"], false, "console.log(JSON.stringify({text:'x'.repeat(20000)}))")];
	const result = await extractDocument(
		{ kind: "docx", mimeType: DOCX_MIME, extension: "docx", filename: "a.docx" },
		new Uint8Array([1, 2, 3]),
		c,
	);
	expect(result.truncated).toBe(true);
	expect(result.text).toContain("Content truncated at 10000 characters");
	expect(result.text.length).toBeLessThan(10200);
});

test("honors a per-step maxPages override", async () => {
	const c = config("http://127.0.0.1:1");
	c.documents.extractors = [{
		...documentBackend(c, "paged", ["docx"], true, "console.log(JSON.stringify({pages:[{text:'one'},{text:'two'},{text:'three'}]}))"),
		maxPages: 1,
	}];
	const result = await extractDocument(
		{ kind: "docx", mimeType: DOCX_MIME, extension: "docx", filename: "a.docx" },
		new Uint8Array([1, 2, 3]),
		c,
	);
	expect(result.text).toContain("one");
	expect(result.text).not.toContain("two");
	expect(result.text).toContain("Extracted pages 1-1 of 3");
});

test("does not use remote document backends when allowRemote is false", async () => {
	const c = config("http://127.0.0.1:1");
	c.documents.extractors = [{ backend: "deepseek" }];
	await expect(extractDocument(
		{ kind: "pdf", mimeType: "application/pdf", extension: "pdf", filename: "a.pdf" },
		new Uint8Array([1, 2, 3]),
		c,
		{ allowRemote: false },
	)).rejects.toThrow(/No extractor supports pdf/);
});
