import { expect, test } from "bun:test";
import { defaults } from "../src/platform/config.ts";
import { runDocumentCommand } from "../src/documents/command.ts";

test("runs documents.command and reads the output file", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-webtools-test-cache";
	config.documents.command = [
		process.execPath,
		"-e",
		"require('fs').writeFileSync(process.env.PDF_OUTPUT_FILE, '# extracted\\n')",
	];
	const output = await runDocumentCommand({ bytes: new Uint8Array([1, 2, 3]), mimeType: "application/pdf", filename: "document.pdf" }, config);
	expect(output).toBe("# extracted\n");
});

test("reports a timeout separately from an abort", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-webtools-test-cache";
	config.documents.commandTimeoutSeconds = 1;
	config.documents.command = [process.execPath, "-e", "setTimeout(() => {}, 5000)"];
	await expect(runDocumentCommand({ bytes: new Uint8Array([1, 2, 3]), mimeType: "application/pdf", filename: "document.pdf" }, config)).rejects.toThrow(/timed out/);
});

test("fails when the command produces no output", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-webtools-test-cache";
	config.documents.command = [process.execPath, "-e", "process.exit(0)"];
	await expect(runDocumentCommand({ bytes: new Uint8Array([1, 2, 3]), mimeType: "application/pdf", filename: "document.pdf" }, config)).rejects.toThrow(/no output/);
});
