# pi-webtools

Web search and page/document fetching for Pi. Two tools, no curator, no AI summaries, no video.

`web_search` returns raw titles, URLs, and snippets. `fetch_content` returns the source as
Markdown or raw text, and handles web pages, PDFs, Word/PowerPoint/Excel files, EPUB/MOBI,
images, and repositories on GitHub, GitLab, Bitbucket, Codeberg/Gitea, or any HTTPS `.git` URL.

## Install

```bash
pi install npm:@jalaxy33/pi-webtools
pi install ./pi-webtools            # local checkout
pi -e ./pi-webtools                 # try once
```

Requires Node.js 22.19 or newer, and `git` for repository fetches. `curl` is only needed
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
fetch_content({ url: "https://gitlab.com/group/project/-/tree/main/src" })
fetch_content({ url: "https://git.example.com/team/repo.git" })
fetch_content({ url: "https://example.com/data.json", mode: "raw" })
fetch_content({ url: "https://docs.company.com/page", auth: "work" })
```

- Web pages are reduced to readable Markdown with Defuddle, then saved under the cache directory.
  If the page is mostly a JavaScript shell, the configured fallback providers are tried.
- Documents are detected from content type, extension, and magic bytes. PDFs use local `unpdf`
  page by page; Word, PowerPoint, Excel, EPUB, and MOBI can go through `documents.command`; PDFs,
  Word, PowerPoint, and images can optionally use DeepSeek OCR. See [Documents](#documents).
- Images are saved to the cache by default; `documents.images: "ocr"` runs OCR on them instead.
- `auth: "<profile>"` sends the headers configured for that profile. It is limited to HTTPS hosts
  in the profile, refuses cross-origin redirects, and never uses the hosted extraction fallbacks.
- Repository URLs are shallow-cloned into the cache once per repository; other refs become
  worktrees sharing that object store. The result contains the local path, the top-level entries,
  and the README. Use `read`, `grep`, or `bash` on the local path for the rest.
  GitHub uses `/tree/<ref>/<path>` and `/blob/<ref>/<path>`; GitLab uses `/-/tree/...` and
  `/-/blob/...`; Bitbucket uses `/src/...` and `/raw/...`; Codeberg/Gitea uses `/src/branch/...`
  and `/raw/branch/...`. Any other public HTTPS host is recognized when the URL ends in `.git`.
  The plugin does not pass git credentials, so private repositories are out of scope.
- `mode: "raw"` returns the HTTP body as text, including for repository URLs, and never uses
  repository handling or an extraction fallback.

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
Markdown; `sourcePath` is the original document, when one was saved. Failed searches and fetches resolve with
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
    "engines": ["tavily", "firecrawl", "anysearch"],
    "auto": false,
    "numResults": 5
  },
  "fetch": {
    "fallbacks": ["jina", "firecrawl"],
    "maxInlineChars": 30000,
    "timeoutSeconds": 30
  },
  "credentials": {
    "firecrawl": { "baseUrl": "http://127.0.0.1:3002" }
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
  "repos": { "enabled": true, "refreshHours": 168 },
  "documents": {
    "enabled": true,
    "maxMB": 20,
    "maxPages": 100,
    "local": "auto",
    "images": "save"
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

`credentials` at the top level holds API keys and base URLs. `search.engines` is an ordered list of
search backends; `search.auto` prepends the default order when true. If `engines` is present and
`auto` is omitted, the list is treated as explicit (`auto: false`). `fetch.fallbacks` only lists
hosted readers; local `http` extraction is always tried first. The `ssrf.allowRanges` example is the
fake-IP range used by transparent proxies; leave it out on a normal network.

Search providers read their usual environment variables:

| Provider | Credential | Notes |
|---|---|---|
| `tavily` | `TAVILY_API_KEY` | |
| `brave` | `BRAVE_API_KEY` | |
| `exa` | `EXA_API_KEY` | |
| `firecrawl` | `FIRECRAWL_API_KEY` | also used by the fetch fallback; a self-hosted `baseUrl` can replace the key |
| `deepseek` | `DEEPSEEK_API_KEY` | queries are capped at 128 characters |
| `anysearch` | `ANYSEARCH_API_KEY` | key optional; always available |
| `searxng` | `SEARXNG_BASE_URL` | set a base URL; no API key |

With `search.auto: true` (the default when `engines` is absent), the first available provider in
`tavily, brave, exa, firecrawl, deepseek, searxng, anysearch` is used. Because AnySearch works
without a key, the plugin has a working search path out of the box. A tool call with an explicit
`provider` overrides the configured engines for that call; `provider: "auto"` uses the configured
list.

`fetch.fallbacks` is the ordered hosted-reader fallback list. Local `http` extraction is always
tried first. `jina` is keyless; `firecrawl` needs a key or a self-hosted base URL. Both see the
target URL, so remove them if the pages are private.

`repos` controls repository fetching: `enabled`, `timeoutSeconds`, and `refreshHours`. The old
`github` section is accepted as an alias; new config should use `repos`. Repository clones accept
HTTPS URLs only; the plugin does not pass git credentials or support SSH clone URLs.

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
The proxy applies only to this plugin's requests, never to Pi's model calls. Repository clones use
the same proxy decision through git's `http.proxy`.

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
documents are not sent to DeepSeek OCR either; use `documents.command` for local extraction. They
are for pages behind a login, not for browser automation. The plugin does not read Chromium cookie databases; put
the value you need in `headers`, or use a browser tool for pages that require a real browser session.

### Documents

`fetch_content` recognizes document formats by content type, extension, and magic bytes:

| Format | Magic / MIME | Extraction |
|---|---|---|
| PDF | `%PDF-` | `unpdf`, `documents.command`, DeepSeek OCR |
| DOC / DOCX | OLE or ZIP + Office MIME/extension | `documents.command`, DeepSeek OCR |
| PPT / PPTX | OLE or ZIP + Office MIME/extension | `documents.command`, DeepSeek OCR |
| XLS / XLSX | OLE or ZIP + Office MIME/extension | `documents.command` only |
| EPUB | ZIP + EPUB MIME/extension | `documents.command` only |
| MOBI | `BOOKMOBI` header | `documents.command` only |
| Images | PNG/JPEG/GIF/WebP/BMP/TIFF magic | saved by default, optional DeepSeek OCR |
| TXT / MD / CSV / JSON / XML | text MIME | returned directly |
| HTML | `text/html` | Defuddle |

`documents.local` controls the local PDF chain: `auto` (default), `unpdf`, or `command`.

- `auto`: run `documents.command` when configured, then fall back to `unpdf`.
- `unpdf`: local PDF text extraction only.
- `command`: use `documents.command`; do not fall back to `unpdf`. OCR can still run if enabled.

For Word/PowerPoint, the local chain is `documents.command`; there is no built-in Office parser.
XLS/XLSX, EPUB, and MOBI also need `documents.command` because the OCR API does not return text
for those formats. DeepSeek's Files API document parsing returns a `file_id` for a later chat
request, not downloadable Markdown, so it is not used here: the plugin returns source text, not a
model answer.

### Documents command

`documents.command` is an argv array. Each element supports these placeholders:

| Placeholder | Value |
|---|---|
| `{input}` | the downloaded file |
| `{filename}` | its original filename |
| `{mime}` | its content type |
| `{outputDir}` | an empty directory for outputs |
| `{outputFile}` | preferred Markdown output path |
| `{maxPages}` | the configured page limit |

The command runs without a shell, with `DOCUMENT_INPUT`, `DOCUMENT_FILENAME`, `DOCUMENT_MIME`,
`DOCUMENT_OUTPUT_DIR`, `DOCUMENT_OUTPUT_FILE`, and `DOCUMENT_MAX_PAGES` in the environment. It
inherits the rest of the process environment, including any API keys, so only configure a command
you trust. `documents.commandTimeoutSeconds` defaults to 120. The page limit is advisory for an
external command; the plugin cannot enforce it inside a program it does not control. Output is read from `{outputFile}`, then the largest `.md`/`.txt`/`.csv`/`.tsv` file
under `{outputDir}`, then stdout, unless `documents.commandOutput` is set to `"stdout"`, `"file"`,
or `"dir"`.

Examples:

```json
{ "documents": { "command": ["pdftotext", "-layout", "{input}", "{outputFile}"] } }
```

```json
{
  "documents": {
    "command": ["pandoc", "{input}", "-t", "gfm", "-o", "{outputFile}"]
  }
}
```

```json
{
  "documents": {
    "command": ["marker_single", "{input}", "--output_dir", "{outputDir}", "--output_format", "markdown"]
  }
}
```

For XLS/XLSX, EPUB, MOBI, or a hosted parser, point `documents.command` at a small wrapper script
that calls LibreOffice, Calibre, or another converter. The plugin does not bundle those tools.
A failed command falls back to `unpdf` only for PDFs under `local: "auto"`.

### DeepSeek OCR

The optional [DeepSeek OCR backend](https://api-docs.deepseek.com/zh-cn/guides/ocr/) returns
per-page text directly for PDF, Word (DOC/DOCX), PowerPoint (PPT/PPTX), and images. It is not a
chat completion: the plugin uploads the file to `POST /v1/tools/ocr`, gets text back, and never
sends the document to a model for summarization. The response is not stored in Files API.

```json
{
  "documents": {
    "local": "auto",
    "ocr": {
      "backend": "deepseek",
      "mode": "fallback",
      "purpose": "text_recognition",
      "timeoutSeconds": 180
    }
  }
}
```

- `ocr.mode`: `"off"` (default), `"fallback"`, or `"always"`.
  - `off`: never upload a document.
  - `fallback`: upload only when local extraction produced no text.
  - `always`: try OCR first; local extraction remains the fallback.
- `ocr.backend`: currently `"deepseek"`. The interface leaves room for another OCR adapter later.
- `ocr.purpose`: `"text_recognition"` (default) returns plain page text and drops images.
  `"rich_layout_recognition"` keeps layout markers such as `<｜ref｜>` and `<｜box｜>` with
  coordinates; use it only when you need the positions.
- `ocr.timeoutSeconds`: upload plus recognition budget, default 180.
- Credentials: `DEEPSEEK_API_KEY` or `credentials.deepseek.apiKey` (the same key as DeepSeek search).
- Limits: the API accepts files up to 100 MB and 1,000 pages; the plugin still caps the download at
  `documents.maxMB`. OCR processes the whole upload, and `documents.maxPages` truncates the returned text.
- Billing and privacy: the OCR API is billed per page (1.5 CNY per 1,000 pages at the time of
  writing), and the file is uploaded to DeepSeek. Do not enable it for documents that must stay
  local. Authenticated fetches never use OCR; use `documents.command` for those.
- `documents.images`: `"save"` (default) keeps an image path, or `"ocr"` sends images through the
  configured OCR provider. `"ocr"` with `ocr.mode: "off"` is a config error.

Without `documents.command` or `documents.ocr`, a document with no extractable text is saved and
returned with a hint to use a local parser or read the pages as images. No document is uploaded
unless `documents.ocr` is enabled.

## Files

```
~/.pi/agent/webtools.json          # configuration
~/.pi/agent/webtools-cache/        # disposable cache
  pages/<sha256>.md
  documents/<sha256>.<ext>
  documents/<sha256>.md
  images/<sha256>.<ext>
  repos/<host>/<owner>/<repo>/          # default branch checkout
  repos/<host>/<owner>/<repo>/.worktrees/<ref>/   # other refs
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
  With document extraction enabled, fetches use `documents.maxMB` (20 MB) as the read cap.
  Requests time out after 30 seconds.
- Proxying is supported through `network.proxy`; authenticated fetches use static headers from
  `auth` profiles. The plugin does not read browser cookie databases and has no MCP server.
- No curator, no AI summary, no `answer` or `extract` mode, no YouTube or local video, no repository
  PR/issue rendering, and no bundled OCR engine. Scanned documents need `documents.command` or the
  optional DeepSeek OCR upload.
- Repository tree/blob URLs treat the first path segment after the platform marker as the ref.
  Branch names containing `/` need to be reached through the repository view instead.
- Repository fetching accepts HTTPS URLs only. The plugin does not pass git credentials or support
  SSH clone URLs; private repositories are out of scope.

## Migrating from pi-web-access

The config shapes differ, so pi-webtools does not read `~/.pi/agent/web-search.json`. Copy the fields
you need into `webtools.json`, then remove the old files at your convenience:

```bash
rm ~/.pi/agent/web-search.json
rm -rf ~/.pi/agent/web-search-cache ~/.pi/agent/pi-web-access
```

The mapping is direct for keys and base URLs (`tavilyApiKey` → `credentials.tavily.apiKey`,
`firecrawlBaseUrl` → `credentials.firecrawl.baseUrl`, and so on). `maxInlineContentChars` becomes
`fetch.maxInlineChars`. `ssrf.allowRanges` keeps the same name and meaning.

The old top-level `proxy` becomes `network.proxy`; `fetchContent.curl` becomes `network.curl` with
`network.transport: "curl"` when you want it for every request. `lockProxy` has no equivalent
because there is no per-call proxy parameter. `allowBrowserCookies` and
`authFetch` are not migrated: put the needed token or cookie in an `auth.<name>.headers` entry
instead. Old `search.provider` + `search.fallback` and `search.providers` map to
`search.engines` + `search.auto`; old `fetch.providers` maps to `fetch.fallbacks` (`http` is
dropped); old `documents.provider` / `pdf.provider` map to `documents.local`; old `ocr.provider`
maps to `ocr.backend`. The old `github` section maps to `repos`; old `providers` maps to
`credentials`. Old `pdf` settings map to `documents`: `pdf.maxSizeMB` → `documents.maxMB`, `pdf.maxPages` → `documents.maxPages`,
`pdf.command` → `documents.command`, and a string `pdf.ocr` becomes `documents.ocr.mode`. The
`pdf` section itself is accepted as a legacy alias; new config should use `documents`. If both
are present, `documents` wins. The old Datalab, Gemini, and self-hosted PDF endpoints are not
built in; use `documents.command` for a local CLI and `documents.ocr` for DeepSeek OCR.

## Source layout

- `src/platform/` — config, cache, auth headers, network transport, proxy, curl.
- `src/search/` — search use case and provider adapters.
- `src/fetch/` — URL use case, HTTP/HTML, fallback readers.
- `src/fetch/repo/` — repository URL adapters, clone, and read helpers.
- `src/documents/` — format detection, local PDF, `documents.command`, OCR providers.
- `src/shared/` — text and URL helpers.
- `src/tool/` — output formatting for the Pi tools.
- `index.ts` — Pi entry: tool schemas and registration.

Features expose a small public surface through their `index.ts`; concrete providers stay inside
their feature. `platform/` does not import features, and `shared/` imports nothing local.

## Development

```bash
bun install
bun run typecheck
bun test
```

## License

MIT
