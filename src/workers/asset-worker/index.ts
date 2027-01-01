// Cloudflare's asset Worker, reading files from the dev server instead of a manifest built at startup, since the client
// build changes on every rebuild. The Vite plugin extends it the same way.
import { AssetWorkerInner } from '../../../workers-sdk/packages/workers-shared/asset-worker/index.js';

import type { Env } from '../../../workers-sdk/packages/workers-shared/asset-worker/index.js';

interface DevEnv extends Env {
	__RSPACK_ASSETS__: Fetcher;
}

const ORIGIN = 'http://assets.local';

export default class DevAssetWorker extends AssetWorkerInner<DevEnv> {
	#readsFiles = false;
	// the file the last lookup found, already being read to save another trip to the dev server
	#found: { eTag: string; file: Response; } | undefined;

	async #read(eTag: string) {
		return this.env.__RSPACK_ASSETS__.fetch(new URL(`/read?${new URLSearchParams({ eTag })}`, ORIGIN));
	}

	#takeFound() {
		const found = this.#found;
		this.#found = undefined;
		return found;
	}

	override async fetch(request: Request) {
		this.#readsFiles = request.method === 'GET';
		const response = await super.fetch(request);
		// redirects look a file up without reading it
		await this.#takeFound()?.file.body?.cancel();
		const devResponse = new Response(response.body, response);
		// dev files keep their names across rebuilds, so the browser must never reuse a cached copy
		devResponse.headers.delete('ETag');
		devResponse.headers.delete('Cache-Control');
		return devResponse;
	}

	override async unstable_exists(pathname: string) {
		if (!this.#readsFiles) {
			const response = await this.env.__RSPACK_ASSETS__.fetch(new URL(`/exists?${new URLSearchParams({ pathname })}`, ORIGIN));
			return response.json<string | null>();
		}
		const file = await this.#read(pathname);
		if (!file.ok) {
			return null;
		}
		await this.#takeFound()?.file.body?.cancel();
		this.#found = { eTag: pathname, file };
		return pathname;
	}

	override async unstable_getByETag(eTag: string) {
		const found = this.#found?.eTag === eTag ? this.#takeFound() : undefined;
		const response = found?.file ?? await this.#read(eTag);
		if (!response.ok || !response.body) {
			throw new Error(`Asset ${eTag} disappeared before it could be read.`);
		}
		return { readableStream: response.body, contentType: response.headers.get('Content-Type') ?? undefined, cacheStatus: 'MISS' as const };
	}
}
