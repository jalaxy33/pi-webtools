import { test } from "node:test";
import { expect } from "./expect.ts";
import { testDir } from "./paths.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { extractPdfText } from "../src/documents/local-pdf.ts";
import { documentTitle } from "../src/shared/text.ts";

test("extracts page markers and leaves the caller's bytes usable", async () => {
	const bytes = await readFile(join(testDir, "fixtures", "sample.pdf"));
	const result = await extractPdfText(bytes, 10);
	expect(result.text).toStartWith("<!-- Page 1 -->");
	expect(result.text).toContain("Sample PDF");
	expect(result.totalPages).toBeGreaterThan(0);
	// pdf.js transfers the buffer it receives; the fallback OCR path needs the original.
	expect(bytes.byteLength).toBeGreaterThan(0);
});

test("derives a title from the first text line", () => {
	expect(documentTitle("<!-- Page 1 -->\n\n# Sample PDF\n\nbody", "https://example.com/file.pdf")).toBe("Sample PDF");
});
