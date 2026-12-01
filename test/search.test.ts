import { test } from "node:test";
import { expect } from "./expect.ts";
import { defaults } from "../src/platform/config.ts";
import { searchWeb } from "../src/search/index.ts";

const script = (name: string, shared: boolean) => `
let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{
  const results=[{title:'${name}',url:'https://${name}.example/a',snippet:'${name}'}];
  if (${shared}) results.push({title:'shared',url:'https://shared.example/x',snippet:'shared'});
  console.log(JSON.stringify({results}));
});`;

function commandBackend(name: string, shared: boolean): any {
	return {
		name,
		adapter: "command",
		capabilities: ["search"],
		command: { argv: [process.execPath, "-e", script(name, shared)], provides: ["search"], paged: false },
	};
}

test("multiEngine runs command backends in parallel and dedupes URLs", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-search-test";
	config.backends.one = commandBackend("one", true);
	config.backends.two = commandBackend("two", true);
	config.search.engines = ["one", "two"];
	config.search.multiEngine = true;
	const [result] = await searchWeb(["query"], {}, config);
	expect(result!.errors).toEqual([]);
	expect(result!.providers).toEqual(["one", "two"]);
	expect(result!.results.map((hit) => hit.url)).toEqual([
		"https://one.example/a",
		"https://shared.example/x",
		"https://two.example/a",
	]);
});

test("single-engine mode falls back in configured order", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-search-test";
	config.backends.empty = {
		name: "empty",
		adapter: "command",
		capabilities: ["search"],
		command: {
			argv: [process.execPath, "-e", "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>console.log('{\"results\":[]}'))"],
			provides: ["search"],
			paged: false,
		},
	};
	config.backends.one = commandBackend("one", false);
	config.search.engines = ["empty", "one"];
	const [result] = await searchWeb(["query"], {}, config);
	expect(result!.providers).toEqual(["one"]);
	expect(result!.errors).toEqual([{ provider: "empty", error: "no results" }]);
});

test("rejects unknown and unconfigured explicit providers", async () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-search-test";
	config.backends.brave!.apiKey = undefined;
	config.backends.brave!.configuredBaseUrl = false;
	await expect(searchWeb(["q"], { provider: "nope" }, config)).rejects.toThrow(/Unknown search backend/);
	await expect(searchWeb(["q"], { provider: "brave" }, config)).rejects.toThrow(/not configured/);
});
