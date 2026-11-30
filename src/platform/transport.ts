import { join } from "node:path";
import { fetch as undiciFetch, ProxyAgent, type Dispatcher } from "undici";
import type { Config } from "./config.ts";
import { curlFetch } from "./curl.ts";
import { redactProxy, resolveProxy, shouldUseCurl } from "./proxy.ts";

const dispatchers = new Map<string, Dispatcher>();

export async function fetchWithTransport(
	input: string | URL,
	init: RequestInit,
	config: Config,
	options: { maxBytes?: number } = {},
): Promise<Response> {
	const url = input instanceof URL ? input : new URL(input);
	const proxy = resolveProxy(url, config).proxy;

	if (shouldUseCurl(proxy, config)) {
		return curlFetch(url, init, {
			command: config.network.curl,
			proxy,
			maxBytes: options.maxBytes,
			tmpRoot: join(config.cache.dir, "curl"),
		});
	}

	let dispatcher: Dispatcher | undefined;
	if (proxy) {
		const protocol = new URL(proxy).protocol;
		if (protocol.startsWith("socks")) {
			throw new Error(`SOCKS proxies need network.transport "curl": ${redactProxy(proxy)}`);
		}
		dispatcher = dispatcherFor(proxy, () => new ProxyAgent({ uri: proxy }));
	}

	try {
		return await undiciFetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) } as Parameters<typeof undiciFetch>[1]) as unknown as Response;
	} catch (error) {
		if (!proxy) throw error;
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(message.split(proxy).join(redactProxy(proxy)));
	}
}

function dispatcherFor(proxy: string, create: () => Dispatcher): Dispatcher {
	const existing = dispatchers.get(proxy);
	if (existing) return existing;
	const created = create();
	dispatchers.set(proxy, created);
	return created;
}
