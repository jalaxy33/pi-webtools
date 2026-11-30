import { expect, test } from "bun:test";
import { defaults } from "../src/platform/config.ts";
import { isProviderAvailable } from "../src/platform/providers.ts";

test("a self-hosted Firecrawl baseUrl is available without an API key", () => {
	const config = defaults();
	config.credentials.firecrawl = { apiKey: "" };
	expect(isProviderAvailable(config, "firecrawl")).toBe(false);
	config.credentials.firecrawl = { apiKey: "", baseUrl: "http://127.0.0.1:3002" };
	expect(isProviderAvailable(config, "firecrawl")).toBe(true);
});
