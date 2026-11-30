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

Requires Node.js 22.19 or newer, and `git` for GitHub repository fetches. `curl` is only needed
for SOCKS proxies or `network.transport: "curl"`.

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
fetch_content({ url: "https://docs.company.com/page", auth: "work" })
```

- Web pages are reduced to readable Markdown with Defuddle, then saved under the cache directory.
  If the page is mostly a JavaScript shell, the configured fallback providers are tried.
- PDFs are read with local `unpdf`, one page at a time. The original PDF and the extracted
  Markdown are both saved. Scanned PDFs without a text layer are handed back as a file path;
  see [PDF extraction](#pdf-extraction) for the optional local command hook.
- Images are saved to the cache; use the `read` tool on the returned path to view one.
- `auth: "<profile>"` sends the headers configured for that profile. It is limited to HTTPS hosts
  in the profile, refuses cross-origin redirects, and never uses the hosted extraction fallbacks.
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
to `{ urls: [{ url, title, content, error, cachePath?, sourcePath? }] }`. `cachePath` is the saved
Markdown; `sourcePath` is the original PDF, when one was saved. Failed searches and fetches resolve with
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
  "network": {
    "transport": "auto"
  },
  "auth": {
    "work": {
      "hosts": ["docs.company.com"],
      "headers": { "Authorization": "Bearer $DOCS_TOKEN" },
      "cache": "off"
    }
  },
  "github": { "enabled": true, "refreshHours": 168 },
  "pdf": {
    "enabled": true,
    "maxMB": 20,
    "maxPages": 100,
    "provider": "auto"
  },
  "cache": {
    "dir": "~/.pi/agent/webtools-cache",
    "ttlHours": 24,
    "repoTtlDays": 7
  },
  "ssrf": {
    "allowRanges": ["198.18.0.0/15"],
    "trustProxyDns": false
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

### Network and proxy

`network.proxy` is an HTTP, HTTPS, or SOCKS proxy URL. Omit it to use `HTTPS_PROXY` /
`HTTP_PROXY` / `ALL_PROXY`; set it to `""` to force direct connections. `network.noProxy` is
merged with `NO_PROXY`. Loopback and metadata hosts always bypass the proxy.

```json
{ "network": { "proxy": "http://127.0.0.1:7890", "noProxy": ["localhost", ".internal"] } }
```

`network.transport` is `auto` (default), `undici`, or `curl`. `auto` uses undici for HTTP/HTTPS
proxies and curl for SOCKS or when `network.curl` is customized. `network.curl` is the curl
command, for example `["curl_chrome146"]`, which is useful for sites that reject Node's TLS
fingerprint. The command inherits the process environment; only point it at a program you trust.
The proxy applies only to this plugin's requests, never to Pi's model calls.

`ssrf.trustProxyDns` skips the local DNS preflight for hostnames carried by a configured proxy.
Use it only when the proxy resolves DNS remotely. Literal private IPs and `NO_PROXY` hosts are
still checked locally.

### Auth profiles

`auth.<name>` is only used by `fetch_content({ auth: "<name>" })`, or `auth: true` when exactly one
profile exists. A profile requires:

- `hosts`: non-empty hostnames; subdomains match too.
- `headers`: header name to value. `$ENV` and `${ENV}` are expanded, so tokens stay out of the file.
  A referenced variable that is unset is a config error, not an empty header.
- `cache`: `"off"` (default) or `"session"`.

Auth fetches require HTTPS, stay on the original origin, and skip Jina/Firecrawl. Authenticated
PDFs are not sent to DeepSeek OCR either; use `pdf.command` for local extraction. They are for pages
behind a login, not for browser automation. The plugin does not read Chromium cookie databases; put
the value you need in `headers`, or use a browser tool for pages that require a real browser session.

### PDF extraction

The default is local `unpdf` text extraction. Each page is emitted as
`<!-- Page N -->` followed by its text. The original PDF is saved next to the Markdown, so an agent
can use a different tool when needed.

`pdf.provider` is `auto` (default), `unpdf`, or `command`:

- `auto`: run `pdf.command` when configured, then fall back to `unpdf`.
- `unpdf`: local text extraction only.
- `command`: run `pdf.command`; fail instead of falling back to `unpdf`. The separate `pdf.ocr`
  switch can still provide OCR.

`pdf.ocr` is a separate optional switch for hosted OCR; it is described below.

### PDF command

`pdf.command` is an argv array. Each element supports these placeholders:

| Placeholder | Value |
|---|---|
| `{input}` | the PDF file |
| `{outputDir}` | an empty directory for outputs |
| `{outputFile}` | preferred Markdown output path |
| `{maxPages}` | the configured page limit |

The command runs without a shell, with `PDF_INPUT`, `PDF_OUTPUT_DIR`, `PDF_OUTPUT_FILE`, and
`PDF_MAX_PAGES` in the environment. It inherits the rest of the process environment, including any
API keys, so only configure a command you trust. The page limit is advisory for an external command; the plugin
cannot enforce it inside a program it does not control. Output is read from `{outputFile}`, then the
largest `.md`/`.txt` file under `{outputDir}`, then stdout, unless `pdf.commandOutput` is set to
`"stdout"`, `"file"`, or `"dir"`. A failed command falls back to `unpdf` under `auto`.

Examples:

```json
{ "pdf": { "command": ["pdftotext", "-layout", "{input}", "{outputFile}"] } }
```

```json
{
  "pdf": {
    "command": ["marker_single", "{input}", "--output_dir", "{outputDir}", "--output_format", "markdown"]
  }
}
```

### DeepSeek OCR

For scanned PDFs, the optional [DeepSeek OCR backend](https://api-docs.deepseek.com/zh-cn/guides/ocr/)
returns per-page text directly. It is not a chat completion: the plugin uploads the PDF to `POST /v1/tools/ocr`, gets text back, and never
sends the document to a model for summarization. The response is not stored in Files API.

```json
{
  "pdf": {
    "provider": "auto",
    "ocr": "fallback",
    "ocrPurpose": "text_recognition",
    "ocrTimeoutSeconds": 180
  }
}
```

- `ocr`: `"off"` (default), `"fallback"`, or `"always"`.
  - `off`: never upload a PDF.
  - `fallback`: upload only when local extraction produced no text (scanned PDFs).
  - `always`: try OCR first for every PDF; local extraction remains the fallback.
- `ocrPurpose`: `"text_recognition"` (default) returns plain page text and drops images.
  `"rich_layout_recognition"` keeps layout markers such as `<｜ref｜>` and `<｜box｜>` with
  coordinates; use it only when you need the positions.
- `ocrTimeoutSeconds`: upload plus recognition budget, default 180.
- Credentials: `DEEPSEEK_API_KEY` or `providers.deepseek.apiKey` (the same key as DeepSeek search).
- Limits: the API accepts PDFs up to 100 MB and 1,000 pages; the plugin still caps the download at
  `pdf.maxMB`. OCR processes the whole upload, and `pdf.maxPages` truncates the returned text.
- Billing and privacy: the OCR API is billed per page (1.5 CNY per 1,000 pages at the time of
  writing), and the PDF is uploaded to DeepSeek. Do not enable it for documents that must stay
  local. Under `always`, a failed OCR call falls back to local extraction; under `fallback`, the final
  error names the OCR failure.

For OCRmyPDF or a hosted parser, point `pdf.command` at a small wrapper script. The plugin does not
bundle an OCR engine. Without `pdf.command` or `pdf.ocr`, an empty text layer returns the saved PDF
path and a hint to run a local OCR/parser or read the pages as images. No PDF is uploaded unless
`pdf.ocr` is enabled.

## Files

```
~/.pi/agent/webtools.json          # configuration
~/.pi/agent/webtools-cache/        # disposable cache
  pages/<sha256>.md
  pdf/<sha256>.pdf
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
- Every redirect is validated again. Text responses are capped at `fetch.maxBytes` (5 MB by default).
  When PDF extraction is enabled, the read cap is raised to `pdf.maxMB` (20 MB) so PDFs can be
  fetched. Requests time out after 30 seconds.
- Proxying is supported through `network.proxy`; authenticated fetches use static headers from
  `auth` profiles. The plugin does not read browser cookie databases and has no MCP server.
- No curator, no AI summary, no `answer` or `extract` mode, no YouTube or local video, no GitHub
  PR/issue rendering, and no bundled OCR engine. Scanned PDFs need `pdf.command` or the optional
  DeepSeek OCR upload.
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

The old top-level `proxy` becomes `network.proxy`; `fetchContent.curl` becomes `network.curl` with
`network.transport: "curl"` when you want it for every request. `lockProxy` has no equivalent
because there is no per-call proxy parameter. `allowBrowserCookies` and
`authFetch` are not migrated: put the needed token or cookie in an `auth.<name>.headers` entry
instead. `pdf.maxSizeMB` becomes `pdf.maxMB`, and `pdf.maxPages` keeps its name. The old Datalab,
Gemini, and self-hosted PDF endpoints are not built in; use `pdf.command` for a local CLI and
`pdf.ocr: "fallback"` for DeepSeek's OCR endpoint.

## Development

```bash
bun install
bun run typecheck
bun test
```

## License

MIT
