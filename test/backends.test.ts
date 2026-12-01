import { test } from "node:test";
import { expect } from "./expect.ts";
import { defaults } from "../src/platform/config.ts";
import { DEFAULT_SEARCH_ENGINES, isBackendAvailable, resolveBackends } from "../src/platform/backends.ts";
import { mirrorCandidates } from "../src/fetch/repo/clone.ts";
import { parseRepoUrl } from "../src/fetch/repo/index.ts";

test("a self-hosted Firecrawl baseUrl is available without an API key", () => {
	const firecrawl = resolveBackends({ firecrawl: { baseUrl: "http://127.0.0.1:3002" } }).firecrawl!;
	expect(isBackendAvailable(firecrawl)).toBe(true);
	const official = resolveBackends({}).firecrawl!;
	official.apiKey = undefined;
	expect(isBackendAvailable(official)).toBe(false);
});

test("inherits settings and capabilities", () => {
	const backends = resolveBackends({
		"local-firecrawl": { inherit: "firecrawl", baseUrl: "http://127.0.0.1:3002" },
	});
	expect(backends["local-firecrawl"]).toMatchObject({
		adapter: "firecrawl",
		baseUrl: "http://127.0.0.1:3002",
		capabilities: ["search", "fetch"],
	});
});

test("parses a self-hosted GitLab layout", () => {
	expect(parseRepoUrl("https://git.corp.example/group/sub/project/-/tree/main/src", "gitlab")).toMatchObject({
		host: "git.corp.example",
		owner: "group/sub",
		repo: "project",
		kind: "tree",
		ref: "main",
		path: "src",
	});
});

test("renders host-replacement and template mirrors", () => {
	const target = parseRepoUrl("https://github.com/owner/repo.git")!;
	expect(mirrorCandidates(target, {
		"github.com": [
			"https://mirror.example",
			"https://proxy.example/https://github.com/{{namespace}}/{{repo}}.git",
		],
	})).toEqual([
		"https://mirror.example/owner/repo.git",
		"https://proxy.example/https://github.com/owner/repo.git",
		"https://github.com/owner/repo.git",
	]);
});

test("defaults expose the expected backends", () => {
	expect(DEFAULT_SEARCH_ENGINES).toEqual(["firecrawl", "tavily", "exa"]);
	const config = defaults();
	expect(config.backends.local?.capabilities).toEqual(["fetch"]);
	expect(config.backends.unpdf?.documents).toEqual({ formats: ["pdf"], paged: true });
	expect(config.backends.deepseek?.documents?.paged).toBe(true);
	expect(config.backends.git?.repos?.layout).toBe("auto");
});
