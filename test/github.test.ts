import { expect, test } from "bun:test";
import { parseGitHubUrl } from "../src/fetch/github.ts";

test("parses repository URLs", () => {
	expect(parseGitHubUrl("https://github.com/octocat/Hello-World")).toEqual({ kind: "repo", owner: "octocat", repo: "Hello-World" });
	expect(parseGitHubUrl("https://github.com/octocat/Hello-World.git")).toEqual({ kind: "repo", owner: "octocat", repo: "Hello-World" });
});

test("parses tree, blob, and raw URLs", () => {
	expect(parseGitHubUrl("https://github.com/octocat/Hello-World/tree/master")).toEqual({ kind: "repo", owner: "octocat", repo: "Hello-World", ref: "master" });
	expect(parseGitHubUrl("https://github.com/owner/repo/tree/main/src/lib")).toEqual({ kind: "tree", owner: "owner", repo: "repo", ref: "main", path: "src/lib" });
	expect(parseGitHubUrl("https://github.com/owner/repo/blob/main/src/index.ts")).toEqual({ kind: "blob", owner: "owner", repo: "repo", ref: "main", path: "src/index.ts" });
	expect(parseGitHubUrl("https://raw.githubusercontent.com/owner/repo/main/README.md")).toEqual({ kind: "blob", owner: "owner", repo: "repo", ref: "main", path: "README.md" });
});

test("leaves pull requests and issues to normal HTTP fetching", () => {
	expect(parseGitHubUrl("https://github.com/owner/repo/pull/12")).toBeNull();
	expect(parseGitHubUrl("https://github.com/owner/repo/issues/12")).toBeNull();
});

test("rejects path traversal and non-GitHub hosts", () => {
	expect(parseGitHubUrl("https://github.com/owner/repo/blob/main/%2e%2e/secret")).toBeNull();
	expect(parseGitHubUrl("https://example.com/owner/repo")).toBeNull();
});
