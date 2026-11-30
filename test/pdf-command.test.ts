import { expect, test } from "bun:test";
import { defaults } from "../src/config.ts";
import { runPdfCommand } from "../src/pdf-command.ts";

test("runs pdf.command and reads the output file", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-webtools-test-cache";
	config.pdf.command = [
		process.execPath,
		"-e",
		"require('fs').writeFileSync(process.env.PDF_OUTPUT_FILE, '# extracted\\n')",
	];
	const output = await runPdfCommand(new Uint8Array([1, 2, 3]), config, 10);
	expect(output).toBe("# extracted\n");
});

test("fails when the command produces no output", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-webtools-test-cache";
	config.pdf.command = [process.execPath, "-e", "process.exit(0)"];
	await expect(runPdfCommand(new Uint8Array([1, 2, 3]), config, 10)).rejects.toThrow(/no output/);
});
