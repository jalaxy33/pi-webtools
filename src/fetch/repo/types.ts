export type RepoKind = "repo" | "tree" | "blob";

export type RepoBase = {
	host: string;
	owner: string;
	repo: string;
	cloneUrl: string;
	url: string;
};

export type RepoTarget =
	| (RepoBase & { kind: "repo"; ref?: string })
	| (RepoBase & { kind: "tree"; ref: string; path: string })
	| (RepoBase & { kind: "blob"; ref: string; path: string });
