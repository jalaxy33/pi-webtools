# Configuration

The config file is `~/.pi/agent/webtools.json`. When `PI_CODING_AGENT_DIR` is set, the file is `webtools.json` inside that directory. `PI_WEBTOOLS_CONFIG` points at a different file.

Every field is optional. Unknown keys are rejected. Configuration is read at startup and again on each tool call; `exposure` and `enabled` take effect at startup. The plugin never writes the file.

A `$schema` key is accepted and ignored; it is not required.

## Environment variables

Environment variables are expanded only in these fields:

- `backends.*.apiKey`
- `backends.*.baseUrl`
- `backends.*.http.headers.*`
- `fetch.auth.*.headers.*`
- `network.proxy`
- `network.noProxy[]`
- `cache.dir`

Syntax is `$NAME` or `${NAME}`. `$$` writes a literal `$`. A referenced variable that is unset or empty is a configuration error, not an empty string. An explicit reference never falls back to a built-in variable.

Command arguments, `userAgent`, host lists, and enum values are not expanded.

`{{...}}` is a separate placeholder syntax, used only in `http.auth.value` and `repos.mirrors`. It is substituted when the request or clone is made, after environment expansion.

## Backends

`backends` is a named registry. Built-in backends exist without an entry. A user entry either overrides an existing backend or defines a new one.

```json
{
  "backends": {
    "tavily": { "apiKey": "$TAVILY_API_KEY" },
    "local-firecrawl": { "inherit": "firecrawl", "baseUrl": "http://127.0.0.1:3002" },
    "internal-search": {
      "command": {
        "argv": ["/opt/pi/bin/internal-search"],
        "provides": ["search"]
      }
    },
    "remote-fetch": {
      "apiKey": "$REMOTE_KEY",
      "baseUrl": "https://remote.example",
      "http": {
        "provides": ["fetch"],
        "paths": { "fetch": "/v1/read" },
        "auth": { "header": "X-API-Key", "value": "{{apiKey}}" },
        "headers": { "Accept": "application/json" }
      }
    }
  }
}
```

An entry can use one of four forms:

1. Same-name override of a built-in: `apiKey`, `baseUrl`, `hosts`, `layout`
2. `inherit`: base another backend and override fields
3. `command`: a new command backend
4. `http`: a new HTTP backend

Fields are merged by name; object fields are merged recursively. An inherited backend keeps its capabilities.

Command fields:

| Field | Type | Notes |
|---|---|---|
| `argv` | string[] | required, runs without a shell |
| `provides` | capability[] | required |
| `formats` | document format[] | required for `documents` |
| `paged` | boolean | default false |
| `hosts` | string[] | required for `repos` |

HTTP fields:

| Field | Type | Notes |
|---|---|---|
| `provides` | capability[] | required |
| `paths` | object | per capability; defaults `/search`, `/fetch`, `/documents`, `/repos` |
| `auth` | `{ header, value }` | `value` must contain exactly one `{{apiKey}}`; `Host`, `Content-Length`, and `Content-Type` are reserved |
| `headers` | object | static headers |
| `formats` | document format[] | required for `documents` |
| `paged` | boolean | default false |
| `hosts` | string[] | required for `repos` |

`apiKey` and `baseUrl` are connection settings for built-in-style and HTTP backends. Command backends reject them.

Without `http.auth`, an HTTP backend with `apiKey` sends `Authorization: Bearer <key>`.

### Built-in backends

| Name | Capabilities | Environment | Default address | Documents |
|---|---|---|---|---|
| `tavily` | search | `TAVILY_API_KEY` | `https://api.tavily.com` | |
| `exa` | search | `EXA_API_KEY` | `https://api.exa.ai` | |
| `firecrawl` | search, fetch | `FIRECRAWL_API_KEY` | `https://api.firecrawl.dev` | |
| `brave` | search | `BRAVE_API_KEY` | `https://api.search.brave.com` | |
| `searxng` | search | `SEARXNG_BASE_URL` | requires a base URL | |
| `deepseek` | search, documents | `DEEPSEEK_API_KEY` | `https://api.deepseek.com` | pdf, doc, docx, ppt, pptx, image; paged |
| `anysearch` | search | `ANYSEARCH_API_KEY` | `https://api.anysearch.com` | |
| `jina` | fetch | none | `https://r.jina.ai` | |
| `local` | fetch | none | | local HTTP, Defuddle, auth, document detection |
| `unpdf` | documents | none | | pdf; paged |
| `git` | repos | none | | built-in site layouts |

`local` is local extraction, not "local files". It performs the HTTP request on this machine and does not send the target URL to a third party.

## Wire protocol

Command and HTTP backends receive:

```json
{ "protocol": "pi-web-tools/1", "feature": "search", "request": {} }
```

Responses are JSON:

- search: `{ "results": [{ "title", "url", "snippet", "date?" }] }`
- fetch: `{ "title?", "content", "mimeType?" }`
- documents: `{ "text" }` or `{ "pages": [{ "text" }] }`
- repos: `{ "title?", "content", "sourcePath?" }`

Command backends read the envelope from stdin and write the response to stdout. A non-zero exit code or invalid JSON is an error. The command inherits the process environment.

HTTP backends receive a POST. Search, fetch, and repos use a JSON body. Documents use `multipart/form-data` with `protocol`, `feature`, `output`, optional `maxPages`, and `file`.

## search

```json
{
  "search": {
    "enabled": true,
    "engines": [],
    "multiEngine": false,
    "numResults": 5,
    "maxSnippetChars": 500,
    "timeoutSeconds": 30,
    "maxInlineContentChars": 12000
  }
}
```

| Field | Default | Notes |
|---|---|---|
| `enabled` | true | tool registration, startup only |
| `engines` | [] | empty means `firecrawl, tavily, exa`; a non-empty list is used exactly in order |
| `multiEngine` | false | run every available engine in parallel and merge results |
| `numResults` | 5 | per query and per engine, 1–20 |
| `maxSnippetChars` | 500 | per result, 100–4000 |
| `timeoutSeconds` | 30 | per engine, 1–120 |
| `maxInlineContentChars` | global | optional override |

Up to three queries run in parallel. Without `multiEngine`, engines are tried in order until one returns results. With `multiEngine`, results are merged in engine order, deduplicated by URL, and each result keeps its backend name. An explicit `provider` argument always uses one backend and overrides `multiEngine`.

`domainFilter` is passed natively by Tavily, Exa, and Firecrawl. Brave, DeepSeek, AnySearch, and SearXNG receive it as `site:` query terms, so their recall depends on how each service ranks those queries. `recencyFilter` is passed natively by Tavily, Exa, Firecrawl, Brave, and SearXNG; DeepSeek and AnySearch receive an `after:` query term.

## fetch

```json
{
  "fetch": {
    "enabled": true,
    "backends": ["local", "jina", "firecrawl"],
    "timeoutSeconds": 30,
    "maxBytes": 5242880,
    "maxContentChars": 500000,
    "maxInlineContentChars": 30000,
    "userAgent": "…",
    "auth": {}
  }
}
```

`backends` is ordered. `local` runs this machine's HTTP extraction and is normally first. Hosted readers see the target URL. `mode: "raw"` only uses `local`.

When `local` saves a document or image, the document pipeline handles it and hosted readers are not tried.

### Auth profiles

`fetch.auth.<name>` is available only to `web_fetch`:

```json
{
  "fetch": {
    "auth": {
      "work": {
        "hosts": ["docs.company.com"],
        "headers": { "Authorization": "Bearer $DOCS_TOKEN" },
        "cache": "off"
      }
    }
  }
}
```

- `hosts` matches the host and its subdomains
- `headers` values expand environment variables; an unset variable is an error
- `cache` is `"off"` or `"session"`
- only HTTPS, same-origin redirects, no hosted readers, no document services

## repos

```json
{
  "repos": {
    "enabled": true,
    "backends": ["git"],
    "timeoutSeconds": 60,
    "refreshHours": 168,
    "mirrors": {
      "github.com": [
        "https://mirror.example",
        "https://proxy.example/https://github.com/{{namespace}}/{{repo}}.git"
      ]
    }
  }
}
```

- `backends` is an ordered list of repos-capable backends
- `refreshHours` controls how often the built-in `git` backend re-clones
- `mirrors` applies to the `git` backend only; attempts run in order and the original URL is last

A mirror string without `{{...}}` replaces the origin and keeps `/<namespace>/<repo>.git`. A template may use:

`{{host}}`, `{{namespace}}`, `{{repo}}`, `{{ref}}`, `{{path}}`, `{{url}}`

An entry with placeholders must use `{{url}}` or both `{{namespace}}` and `{{repo}}`.

Self-hosted sites with a standard layout:

```json
{
  "backends": {
    "corp-gitlab": {
      "inherit": "git",
      "hosts": ["git.corp.example"],
      "layout": "gitlab"
    }
  },
  "repos": { "backends": ["corp-gitlab", "git"] }
}
```

Layouts: `auto`, `github`, `gitlab`, `bitbucket`, `gitea`, `generic`. `generic` only recognizes explicit `.git` URLs.

A site without git needs a custom backend:

```json
{
  "backends": {
    "corp-repo": {
      "http": {
        "provides": ["repos"],
        "hosts": ["repos.corp.example"],
        "paths": { "repos": "/v1/read" }
      }
    }
  },
  "repos": { "backends": ["corp-repo", "git"] }
}
```

Only HTTPS clones are allowed. Loopback HTTP needs a matching `network.ssrf.allowRanges` entry. Built-in repository fetching does not pass credentials.

## documents

```json
{
  "documents": {
    "enabled": true,
    "maxMB": 20,
    "maxPages": 100,
    "maxContentChars": 2000000,
    "timeoutSeconds": 120,
    "unhandled": "save",
    "extractors": [
      { "backend": "unpdf" },
      { "backend": "docx-command", "formats": ["docx", "pptx", "xlsx", "epub", "mobi"] },
      { "backend": "deepseek", "output": "text" }
    ]
  }
}
```

Text and HTML do not enter the pipeline. For other formats, the first extractor whose formats include the detected format is tried; a failure or empty result continues to the next. If nothing handles the file, `unhandled` decides whether it is saved and returned as a path or reported as an error.

| Field | Default | Notes |
|---|---|---|
| `maxMB` | 20 | download limit, 1–50 |
| `maxPages` | 100 | page limit, 1–1000 |
| `maxContentChars` | global | optional override |
| `timeoutSeconds` | 120 | per extractor |
| `unhandled` | save | `save` or `error` |

Extractor fields:

| Field | Notes |
|---|---|
| `backend` | required, must provide `documents` |
| `formats` | narrows the backend's formats; must be a subset |
| `output` | `text` or `layout` |
| `maxPages` | only when the backend is paged |
| `timeoutSeconds` | per-extractor override |

Formats: `pdf`, `doc`, `docx`, `ppt`, `pptx`, `xls`, `xlsx`, `epub`, `mobi`, `image`.

The built-in `deepseek` backend accepts `output: "layout"` and maps it to `rich_layout_recognition`; the default `text` maps to `text_recognition`.

`maxPages` applies only to paged backends. `unpdf` and `deepseek` are paged. A custom backend declares `paged: true` in its `command` or `http` block. Setting `documents.maxPages` without any paged extractor is a configuration error.

A documents command backend:

```json
{
  "backends": {
    "docx-command": {
      "command": {
        "argv": ["/opt/pi/bin/doc2md"],
        "provides": ["documents"],
        "formats": ["docx", "pptx", "xlsx", "epub", "mobi"],
        "paged": false
      }
    }
  }
}
```

The command receives `{ filename, mimeType, output, maxPages?, path }` in the request and returns `{ text }`.

## network

```json
{
  "network": {
    "proxy": "http://127.0.0.1:7890",
    "noProxy": ["localhost", ".internal"],
    "transport": "auto",
    "curl": ["curl"],
    "ssrf": {
      "allowRanges": ["198.18.0.0/15"],
      "trustProxyDns": false
    }
  }
}
```

- `proxy` omitted means `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`; `""` forces direct connections
- `noProxy` is merged with `NO_PROXY`
- `transport`: `auto`, `undici`, or `curl`
- `curl` is the curl argv; it inherits the process environment
- `ssrf.allowRanges` exempts specific CIDR ranges from the private-address check
- `ssrf.trustProxyDns` skips the local DNS preflight for hostnames carried by a proxy

Loopback and metadata hosts always bypass the proxy. Every HTTP request from built-in and custom HTTP backends uses this transport.

## cache

```json
{
  "cache": {
    "dir": "",
    "retainHours": 24,
    "repoRetainDays": 7,
    "maxMB": 2048
  }
}
```

`dir` defaults to `os.tmpdir()/pi-web-tools-<uid>`. Everything under it is disposable:

```
records/     search and fetch records
pages/       web Markdown and raw text
documents/   extracted document Markdown
images/      saved images
downloads/   original PDF, DOCX, XLSX, EPUB, MOBI files
commands/    command backend working directories
curl/        curl temporary files
repos/       git clones and worktrees
```

- `retainHours` deletes files older than the configured age
- `repoRetainDays` deletes repositories not used for that many days
- `maxMB` caps the total size; `0` disables the cap. Cleanup removes scratch files first, then pages and images, documents, records, and repositories last
- `cachePath` and `sourcePath` in results are temporary and may disappear after a restart or cleanup

Directories are created with `0700` and files with `0600`. Cache paths are isolated by backend where applicable, including repository mirrors.

## exposure and enabled

`exposure` is `direct`, `codemode`, or `deferred`. `search.enabled` and `fetch.enabled` control whether the tools are registered at startup. `documents.enabled` disables document extraction but keeps page fetching. `repos.enabled` disables repository routing; those URLs are fetched normally.

## Example

```json
{
  "exposure": "codemode",
  "maxInlineContentChars": 30000,
  "maxContentChars": 2000000,
  "backends": {
    "local-firecrawl": { "inherit": "firecrawl", "baseUrl": "http://127.0.0.1:3002" }
  },
  "search": { "engines": ["tavily", "exa"], "multiEngine": false },
  "fetch": {
    "backends": ["local", "jina", "local-firecrawl"],
    "auth": {
      "work": {
        "hosts": ["docs.company.com"],
        "headers": { "Authorization": "Bearer $DOCS_TOKEN" }
      }
    }
  },
  "repos": {
    "backends": ["git"],
    "mirrors": { "github.com": ["https://gh-mirror.example"] }
  },
  "documents": {
    "extractors": [
      { "backend": "unpdf" },
      { "backend": "deepseek" }
    ]
  },
  "network": {
    "ssrf": { "allowRanges": ["198.18.0.0/15"] }
  },
  "cache": { "maxMB": 1024 }
}
```
