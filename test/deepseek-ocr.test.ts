import { expect, test } from "bun:test";
import http from "node:http";
import { defaults } from "../src/platform/config.ts";
import { recognizeDocument } from "../src/documents/deepseek-ocr.ts";

async function withServer(
	handler: (body: Buffer, res: http.ServerResponse) => void,
	run: (baseUrl: string) => Promise<void>,
): Promise<void> {
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => handler(Buffer.concat(chunks), res));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	try {
		await run(`http://127.0.0.1:${port}`);
	} finally {
		server.close();
	}
}

test("sends purpose before the file and parses page text", async () => {
	await withServer((body, res) => {
		const text = body.toString("latin1");
		expect(text.indexOf('name="purpose"')).toBeLessThan(text.indexOf('name="file"'));
		expect(text).toContain("text_recognition");
		res.writeHead(200, { "content-type": "application/json" });
		res.end('\n\n{"page_count":1,"pages":[{"index":0,"text":"hello","finish_reason":"stop"}]}\n');
	}, async (baseUrl) => {
		const config = defaults();
		config.network.proxy = "";
		config.credentials.deepseek = { apiKey: "test-key", baseUrl };
		const result = await recognizeDocument({ bytes: new Uint8Array([1, 2, 3]), mimeType: "application/pdf", filename: "document.pdf" }, config);
		expect(result.pages).toBe(1);
		expect(result.text).toBe("<!-- Page 1 -->\n\nhello");
	});
});

test("reports an error object in a 200 response", async () => {
	await withServer((_body, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end('{"error":{"message":"bad document"}}');
	}, async (baseUrl) => {
		const config = defaults();
		config.network.proxy = "";
		config.credentials.deepseek = { apiKey: "test-key", baseUrl };
		await expect(recognizeDocument({ bytes: new Uint8Array([1, 2, 3]), mimeType: "application/pdf", filename: "document.pdf" }, config)).rejects.toThrow(/bad document/);
	});
});

test("limits returned OCR pages to documents.maxPages", async () => {
	await withServer((_body, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({
			page_count: 2,
			pages: [
				{ index: 0, text: "first", finish_reason: "stop" },
				{ index: 1, text: "second", finish_reason: "stop" },
			],
		}));
	}, async (baseUrl) => {
		const config = defaults();
		config.network.proxy = "";
		config.documents.maxPages = 1;
		config.credentials.deepseek = { apiKey: "test-key", baseUrl };
		const result = await recognizeDocument({ bytes: new Uint8Array([1, 2, 3]), mimeType: "application/pdf", filename: "document.pdf" }, config);
		expect(result.text).toContain("first");
		expect(result.text).not.toContain("second");
		expect(result.text).toContain("OCR extracted pages 1-1 of 2");
	});
});
