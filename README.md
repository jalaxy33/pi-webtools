# pi-webtools

Web search and page fetching for Pi. Two tools, no curator, no AI summaries, no video.

`web_search` returns raw titles, URLs, and snippets. `fetch_content` returns the source as
Markdown or raw text, and handles web pages, PDFs, images, and GitHub repositories.

## Install

```bash
pi install npm:@jalaxy33/pi-webtools
pi install ./pi-webtools            # local checkout
pi -e ./pi-webtools                 # try once
```

Requires Node.js 22.19 or newer, and `git` for GitHub repository fetches.

## Tools

### web_search

```js
web_search({ query: "typescript 5.9 release notes" })
web_search({ queries: ["query 1", "query 2"], numResults: 8 })
web_search({ query: "latest news", recencyFilter: "week" })
web_search({ query: "sigstore", domainFilter: ["github.com", "-gist.github.com"] })
web_search({ query: "golang generics", provider: "exa" })
```

The result is a numbered list of titles, URLs, and snippets. The plugin calls no model and generates
no summary. Batch queries run three at a time. An explicit `provider` disables the fallback list.

### fetch_content

```js
fetch_content({ url: "https://example.com/article" })
fetch_content({ urls: ["https://a.example", "https://b.example"] })
fetch_content({ url: "https://github.com/owner/repo" })
fetch_content({ url: "https://example.com/data.json", mode: "raw" })
```

- Web pages are reduced to readable Markdown with Defuddle, then saved under the cache directory.
  If the page is mostly a JavaScript shell, the configured fallback providers are tried.
- PDFs are converted with local `unpdf`; scanned PDFs without a text layer are not OCR'd.
- Images are saved to the cache; use the `read` tool on the returned path to view one.
- GitHub repository URLs are shallow-cloned into the cache. The result contains the local path, the
  top-level entries, and the README. Use `read`, `grep`, or `bash` on the local path for the rest.
  `/tree/<ref>/<path>` lists a directory and `/blob/<ref>/<path>` returns a file.
- `mode: "raw"` returns the HTTP body as text and never uses an extraction fallback.

When `fetch_content` is called directly, long content is cut at `fetch.maxInlineChars` and the full
text is named in a cache path. From a codemode script the structured result contains the full text.

## Codemode

Both tools carry an `outputSchema`, so codemode scripts get data instead of prompt text:

```js
const search = await tools.web_search({ query: "typescript 5.9 release notes" });
const urls = search.queries[0].results.slice(0, 2).map((result) => result.url);
const pages = await tools.fetch_content({ urls });
return pages.urls.map(({ url, title, content }) => ({ url, title, firstLine: content.split("\n")[0] }));
```

`web_search` resolves to `{ queries: [{ query, provider, results, error }] }` and `fetch_content`
to `{ urls: [{ url, title, content, error, cachePath? }] }`. Failed searches and fetches resolve with
`error` set; invalid arguments reject.

## Exposure

`exposure` in the config controls what the model sees. The default is `direct`.

| Value | System prompt | Codemode description |
|---|---|---|
| `direct` | full declarations and guidelines | `mode: "on"` adds a one-line script hint |
| `codemode` | nothing | full declarations and guidelines |
| `deferred` | nothing | nothing; a short `<web_access>` hint is added when codemode or tool_search is active |

`codemode` is the compact choice when codemode is installed. `deferred` is the zero-listing choice;
the tools stay callable by name from codemode scripts. Restart Pi after changing `exposure`.

## Configuration

The config file is `~/.pi/agent/webtools.json` (inside `PI_CODING_AGENT_DIR` when set;
`PI_WEBTOOLS_CONFIG` overrides the path). Every field is optional. The plugin never writes this file. Environment variables are expanded in string values
with `$NAME` or `${NAME}`.

```json
{
  "exposure": "direct",
  "search": {
    "provider": "tavily",
    "fallback": ["firecrawl", "anysearch"],
    "numResults": 5
  },
  "fetch": {
    "providers": ["http", "jina", "firecrawl"],
    "maxInlineChars": 30000,
    "timeoutSeconds": 30
  },
  "providers": {
    "firecrawl": { "baseUrl": "https://api.firecrawl.dev" }
  },
  "github": { "enabled": true, "refreshHours": 168 },
  "pdf": { "enabled": true, "maxMB": 20 },
  "cache": {
    "dir": "~/.pi/agent/webtools-cache",
    "ttlHours": 24,
    "repoTtlDays": 7
  },
  "ssrf": {
    "allowRanges": ["198.18.0.0/15"]
  }
}
```

`search.provider: "auto"` picks the first available provider. The `ssrf.allowRanges` example is the
fake-IP range used by transparent proxies; leave it out on a normal network.

Search providers read their usual environment variables:

| Provider | Credential | Notes |
|---|---|---|
| `tavily` | `TAVILY_API_KEY` | |
| `brave` | `BRAVE_API_KEY` | |
| `exa` | `EXA_API_KEY` | |
| `firecrawl` | `FIRECRAWL_API_KEY` | also used by the fetch fallback |
| `deepseek` | `DEEPSEEK_API_KEY` | queries are capped at 128 characters |
| `anysearch` | `ANYSEARCH_API_KEY` | key optional; always available |
| `searxng` | `SEARXNG_BASE_URL` | set a base URL; no API key |

When `search.provider` is `"auto"`, the first available provider in
`tavily, brave, exa, firecrawl, deepseek, searxng, anysearch` is used. Because AnySearch works
without a key, the plugin has a working search path out of the box.

`fetch.providers` is the ordered fallback chain. `http` is local extraction. `jina` is a keyless
hosted reader and `firecrawl` needs a key; both see the target URL, so remove them if the pages are
private. `http` is always tried first.

## Files

```
~/.pi/agent/webtools.json          # configuration
~/.pi/agent/webtools-cache/        # disposable cache
  pages/<sha256>.md
  pdf/<sha256>.md
  images/<sha256>.<ext>
  repos/<owner>/<repo>/
```

The cache is cleaned by `pi-clear` automatically. To keep the config through a clean, add it to
`~/.pi/pi-clear.json`:

```json
{
  "keep": ["agent/webtools.json"]
}
```

Removing the plugin is two paths:

```bash
rm ~/.pi/agent/webtools.json
rm -rf ~/.pi/agent/webtools-cache
```

## Security and limits

- Only `http` and `https` are fetched. Hostnames are resolved and loopback, private, link-local, and
  other reserved addresses are refused. `ssrf.allowRanges` exempts specific CIDR ranges, such as the
  fake-IP range many transparent proxies use.
- Every redirect is validated again. Responses are capped at `fetch.maxBytes` (5 MB by default);
  PDF extraction is additionally bounded by `pdf.maxMB` (20 MB). Requests time out after 30 seconds.
- No proxy setting, browser-cookie extraction, authenticated fetch profile, or MCP server.
- No curator, no AI summary, no `answer` or `extract` mode, no YouTube or local video, no GitHub
  PR/issue rendering, and no OCR for scanned PDFs.
- GitHub `tree` and `blob` URLs treat the first path segment after `tree`/`blob` as the ref. Branch
  names containing `/` need to be reached through the repository view instead.

## Migrating from pi-web-access

The config shapes differ, so pi-webtools does not read `~/.pi/agent/web-search.json`. Copy the fields
you need into `webtools.json`, then remove the old files at your convenience:

```bash
rm ~/.pi/agent/web-search.json
rm -rf ~/.pi/agent/web-search-cache ~/.pi/agent/pi-web-access
```

The mapping is direct for keys and base URLs (`tavilyApiKey` → `providers.tavily.apiKey`,
`firecrawlBaseUrl` → `providers.firecrawl.baseUrl`, and so on). `maxInlineContentChars` becomes
`fetch.maxInlineChars`. `ssrf.allowRanges` keeps the same name and meaning.

## Development

```bash
bun install
bun run typecheck
bun test
```

## License

MIT
