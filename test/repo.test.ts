import { test } from "node:test";
import { expect } from "./expect.ts";
import { parseRepoUrl } from "../src/fetch/repo/index.ts";

test("parses GitHub repository, tree, blob, and raw URLs", () => {
	expect(parseRepoUrl("https://github.com/octocat/Hello-World")).toMatchObject({
		host: "github.com", kind: "repo", owner: "octocat", repo: "Hello-World",
	});
	expect(parseRepoUrl("https://github.com/octocat/Hello-World.git")).toMatchObject({
		host: "github.com", kind: "repo", owner: "octocat", repo: "Hello-World",
	});
	expect(parseRepoUrl("https://github.com/owner/repo/tree/main")).toMatchObject({
		kind: "repo", owner: "owner", repo: "repo", ref: "main",
	});
	expect(parseRepoUrl("https://github.com/owner/repo/tree/main/src/lib")).toMatchObject({
		kind: "tree", owner: "owner", repo: "repo", ref: "main", path: "src/lib",
	});
	expect(parseRepoUrl("https://github.com/owner/repo/blob/main/src/index.ts")).toMatchObject({
		kind: "blob", owner: "owner", repo: "repo", ref: "main", path: "src/index.ts",
	});
	expect(parseRepoUrl("https://raw.githubusercontent.com/owner/repo/main/README.md")).toMatchObject({
		host: "github.com", kind: "blob", owner: "owner", repo: "repo", ref: "main", path: "README.md",
	});
});

test("parses GitLab groups and tree, blob, raw URLs", () => {
	const base = { host: "gitlab.com", owner: "group/subgroup", repo: "project" };
	expect(parseRepoUrl("https://gitlab.com/group/subgroup/project")).toMatchObject({ ...base, kind: "repo" });
	expect(parseRepoUrl("https://gitlab.com/group/subgroup/project/-/tree/main")).toMatchObject({ ...base, kind: "repo", ref: "main" });
	expect(parseRepoUrl("https://gitlab.com/group/subgroup/project/-/tree/main/src")).toMatchObject({ ...base, kind: "tree", ref: "main", path: "src" });
	expect(parseRepoUrl("https://gitlab.com/group/subgroup/project/-/blob/main/README.md")).toMatchObject({ ...base, kind: "blob", ref: "main", path: "README.md" });
	expect(parseRepoUrl("https://gitlab.com/group/subgroup/project/-/raw/main/README.md")).toMatchObject({ ...base, kind: "blob", ref: "main", path: "README.md" });
});

test("parses Bitbucket and Gitea-style URLs", () => {
	expect(parseRepoUrl("https://bitbucket.org/workspace/repo")).toMatchObject({
		host: "bitbucket.org", kind: "repo", owner: "workspace", repo: "repo",
	});
	expect(parseRepoUrl("https://bitbucket.org/workspace/repo/src/main")).toMatchObject({
		host: "bitbucket.org", kind: "repo", owner: "workspace", repo: "repo", ref: "main",
	});
	expect(parseRepoUrl("https://bitbucket.org/workspace/repo/src/main/src")).toMatchObject({
		host: "bitbucket.org", kind: "tree", owner: "workspace", repo: "repo", ref: "main", path: "src",
	});
	expect(parseRepoUrl("https://bitbucket.org/workspace/repo/raw/main/README.md")).toMatchObject({
		host: "bitbucket.org", kind: "blob", owner: "workspace", repo: "repo", ref: "main", path: "README.md",
	});
	expect(parseRepoUrl("https://codeberg.org/owner/repo")).toMatchObject({
		host: "codeberg.org", kind: "repo", owner: "owner", repo: "repo",
	});
	expect(parseRepoUrl("https://codeberg.org/owner/repo/src/branch/main")).toMatchObject({
		host: "codeberg.org", kind: "repo", owner: "owner", repo: "repo", ref: "main",
	});
	expect(parseRepoUrl("https://codeberg.org/owner/repo/src/branch/main/src")).toMatchObject({
		host: "codeberg.org", kind: "tree", owner: "owner", repo: "repo", ref: "main", path: "src",
	});
	expect(parseRepoUrl("https://codeberg.org/owner/repo/raw/branch/main/README.md")).toMatchObject({
		host: "codeberg.org", kind: "blob", owner: "owner", repo: "repo", ref: "main", path: "README.md",
	});
});

test("parses explicit .git URLs on other hosts", () => {
	expect(parseRepoUrl("https://git.example.com/team/repo.git")).toMatchObject({
		host: "git.example.com", kind: "repo", owner: "team", repo: "repo",
		cloneUrl: "https://git.example.com/team/repo.git",
	});
	expect(parseRepoUrl("https://git.example.com/team/sub/repo.git")).toMatchObject({
		owner: "team/sub", repo: "repo",
	});
	expect(parseRepoUrl("https://www.git.example.com/team/repo.git")).toMatchObject({
		host: "www.git.example.com", cloneUrl: "https://www.git.example.com/team/repo.git",
	});
	expect(parseRepoUrl("https://git.example.com/~team/repo.git")).toMatchObject({
		owner: "~team", repo: "repo",
	});
	expect(parseRepoUrl("https://www.github.com/owner/repo")).toMatchObject({
		host: "github.com", cloneUrl: "https://github.com/owner/repo.git",
	});
});

test("leaves non-repository URLs to normal HTTP fetching", () => {
	expect(parseRepoUrl("https://github.com/owner/repo/pull/12")).toBeNull();
	expect(parseRepoUrl("https://github.com/owner/repo/issues/12")).toBeNull();
	expect(parseRepoUrl("https://gitlab.com/group/project/-/issues/12")).toBeNull();
	expect(parseRepoUrl("https://bitbucket.org/workspace/repo/commits/main")).toBeNull();
	expect(parseRepoUrl("https://example.com/owner/repo")).toBeNull();
	expect(parseRepoUrl("http://git.example.com/team/repo.git")).toBeNull();
	expect(parseRepoUrl("https://user:pass@git.example.com/team/repo.git")).toBeNull();
});

test("rejects path traversal and unsafe names", () => {
	expect(parseRepoUrl("https://github.com/owner/repo/blob/main/%5C..%5Csecret")).toBeNull();
	expect(parseRepoUrl("https://gitlab.com/group/project/-/blob/main/%5C..%5Csecret")).toBeNull();
	expect(parseRepoUrl("https://codeberg.org/owner/repo/src/branch/main/%5C..%5Csecret")).toBeNull();
	expect(parseRepoUrl("https://github.com/owner/repo/blob/main/a%2Fb")).toBeNull();
	expect(parseRepoUrl("https://git.example.com/team/..%2Frepo.git")).toBeNull();
});
