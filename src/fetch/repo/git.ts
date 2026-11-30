import { execFile } from "node:child_process";
import type { Config } from "../../platform/config.ts";

export function git(args: string[], cwd: string, config?: Config, signal?: AbortSignal): Promise<string> {
	const timeoutSeconds = config ? config.repos.timeoutSeconds : 60;
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			args,
			{
				cwd,
				encoding: "utf8",
				timeout: timeoutSeconds * 1000,
				maxBuffer: 20 * 1024 * 1024,
				signal,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANGUAGE: "C" },
			},
			(error, stdout, stderr) => {
				if (error) {
					const message = (stderr || error.message).trim();
					if (signal?.aborted) {
						reject(new Error("Aborted"));
						return;
					}
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						reject(new Error("git is required for repository fetches"));
						return;
					}
					if (error.killed) {
						reject(new Error(`git timed out after ${timeoutSeconds}s`));
						return;
					}
					reject(new Error(message || error.message));
					return;
				}
				resolve(stdout);
			},
		);
	});
}

