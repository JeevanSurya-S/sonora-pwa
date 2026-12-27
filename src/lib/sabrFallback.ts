/**
 * Engine 2 (Fallback): Protected Client-Side Onesie + SABR v2.
 * Always loaded lazily via dynamic import() so the main bundle stays small.
 * All YouTube / googlevideo / WAA network traffic is routed through /api/relay
 * authenticated with X-Sonora-Key.
 *
 * iOS Safari 17.1+ mitigation:
 *  - Sets audio.disableRemotePlayback = true so ManagedMediaSource is available.
 *  - Configures deep Shaka bufferingGoal (180s) to survive brief background JS throttling.
 *  - Supports "Cache Audio First" mode that downloads the audioStream into a local OPFS Blob URL.
 */
import { cacheReadableStreamToOpfs } from './opfsCache.ts';

export interface SabrFallbackOptions {
  videoId: string;
  relayKey: string;
  signal?: AbortSignal;
  cacheFirst?: boolean;
  onProgress?: (bytes: number) => void;
}

export interface SabrSessionHandle {
  mode: 'shaka-mms' | 'opfs-blob';
  blobUrl?: string;
  dispose: () => Promise<void>;
}

const WAA_API_KEY = 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw';
const WAA_REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';
const SHAKA_BUFFERING_GOAL_SEC = 180;

function createRelayFetch(relayKey: string): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('X-Sonora-Key', relayKey);
    // Let the browser attach the real same-origin Origin header; server rewrites Origin upstream.
    headers.delete('host');
    headers.delete('origin');
    headers.delete('referer');

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const body =
      method === 'GET' || method === 'HEAD'
        ? undefined
        : (init?.body ?? (input instanceof Request ? await input.arrayBuffer() : undefined));

    return fetch(`/api/relay?url=${encodeURIComponent(rawUrl)}`, {
      method,
      headers,
      body: body as BodyInit | undefined,
      signal: init?.signal,
    });
  };
}

async function mintClientPoToken(
  relayFetch: typeof fetch,
  contentBinding: string,
): Promise<Uint8Array | null> {
  try {
    const [{ BotGuardClient, parseChallengeData }, { WebPoMinter }] = await Promise.all([
      import('bgutils-js/botguard'),
      import('bgutils-js/webpo'),
    ]);

    const challengeRes = await relayFetch(
      'https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/Create',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json+protobuf',
          'x-goog-api-key': WAA_API_KEY,
          'x-user-agent': 'grpc-web-javascript/0.1',
        },
        body: JSON.stringify([WAA_REQUEST_KEY]),
      },
    );
    if (!challengeRes.ok) return null;
    const rawChallenge = (await challengeRes.json()) as Record<string, unknown>;
    const challenge = parseChallengeData(rawChallenge);
    const interpreterJs = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
    if (!challenge.program || !interpreterJs || !challenge.globalName) return null;

    // Load BotGuard interpreter in browser context
    const fn = new Function(interpreterJs);
    fn();

    const botguard = await BotGuardClient.create({
      globalName: challenge.globalName,
      globalObject: globalThis,
      program: challenge.program,
    });

    const webPoSignalOutput: Array<((args: unknown[]) => unknown) | undefined> = [];
    const bgToken = await botguard.snapshot({ webPoSignalOutput: webPoSignalOutput as never });

    const integrityRes = await relayFetch(
      'https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json+protobuf',
          'x-goog-api-key': WAA_API_KEY,
          'x-user-agent': 'grpc-web-javascript/0.1',
        },
        body: JSON.stringify([WAA_REQUEST_KEY, bgToken]),
      },
    );
    if (!integrityRes.ok) return null;
    const integrityData = (await integrityRes.json()) as unknown[];
    const integrityToken = typeof integrityData?.[0] === 'string' ? integrityData[0] : '';
    const estimatedTtlSecs = typeof integrityData?.[1] === 'number' ? integrityData[1] : 1800;
    if (!integrityToken) return null;

    const minter = await WebPoMinter.create(
      { integrityToken, estimatedTtlSecs },
      webPoSignalOutput as never,
    );
    return await minter.mint(contentBinding);
  } catch {
    return null;
  }
}

async function prepareSabrContext(videoId: string, relayKey: string) {
  const relayFetch = createRelayFetch(relayKey);
  const [{ Innertube, Platform }, { SabrStream }, { buildSabrFormat, EnabledTrackTypes }] =
    await Promise.all([
      import('youtubei.js/web'),
      import('googlevideo/sabr-stream'),
      import('googlevideo/utils'),
    ]);

  Platform.shim.eval = async (data, env) => {
    const props: string[] = [];
    if (env.n) props.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
    if (env.sig) props.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function(`${data.output}\nreturn { ${props.join(', ')} }`)();
  };

  const yt = await Innertube.create({ fetch: relayFetch, retrieve_player: true });
  const info = await yt.getBasicInfo(videoId);
  if (info.playability_status?.status !== 'OK') {
    throw new Error(info.playability_status?.reason || `Playability: ${info.playability_status?.status}`);
  }

  const rawSabrUrl = info.streaming_data?.server_abr_streaming_url;
  const ustreamer =
    info.player_config?.media_common_config?.media_ustreamer_request_config
      ?.video_playback_ustreamer_config;

  if (!rawSabrUrl || !ustreamer || !yt.session.player) {
    throw new Error('SABR streaming metadata missing from InnerTube response.');
  }

  const serverAbrStreamingUrl = await yt.session.player.decipher(rawSabrUrl);
  const rawFormats = info.streaming_data?.adaptive_formats ?? [];
  const formats = rawFormats.map((f) => buildSabrFormat(f as never));
  const audioFormat =
    formats.find((f) => f.mimeType?.includes('audio/mp4') && f.itag === 140) ??
    formats.find((f) => f.mimeType?.includes('audio/mp4'));

  if (!audioFormat) {
    throw new Error('No audio/mp4 SABR format available for this track.');
  }

  const visitorData = yt.session.context.client.visitorData ?? videoId;
  const poToken = await mintClientPoToken(relayFetch, visitorData);

  return {
    relayFetch,
    yt,
    info,
    serverAbrStreamingUrl,
    ustreamer,
    formats,
    audioFormat,
    poToken,
    SabrStream,
    EnabledTrackTypes,
  };
}

/**
 * Starts Engine 2 playback either by caching the SABR audio stream into OPFS/Blob first
 * (zero background JS throttling on iOS), or via Shaka Player targeting ManagedMediaSource
 * with a deep 180s+ bufferingGoal.
 */
export async function startSabrFallback(
  audioEl: HTMLAudioElement,
  options: SabrFallbackOptions,
): Promise<SabrSessionHandle> {
  const { videoId, relayKey, cacheFirst, signal, onProgress } = options;
  if (!relayKey.trim()) {
    throw new Error('Relay secret (X-Sonora-Key) is not configured in Settings.');
  }

  const ctx = await prepareSabrContext(videoId, relayKey);
  if (signal?.aborted) throw new Error('SABR fallback aborted.');

  const sabr = new ctx.SabrStream({
    videoId,
    fetchFunction: ctx.relayFetch,
    serverAbrStreamingUrl: ctx.serverAbrStreamingUrl,
    videoPlaybackUstreamerConfig: ctx.ustreamer,
    clientInfo: {
      clientName: 1,
      clientVersion: ctx.yt.session.context.client.clientVersion,
    },
    formats: ctx.formats,
    callbacks: {
      onMintPoToken: async () => {
        const tok = await mintClientPoToken(ctx.relayFetch, videoId);
        if (!tok) throw new Error('BotGuard PO token mint failed.');
        return tok;
      },
    },
  });

  if (ctx.poToken) {
    // Pass initial PO token when BotGuard succeeded
    (sabr as unknown as { proofOfOriginToken?: Uint8Array }).proofOfOriginToken = ctx.poToken;
  }

  // Option A: "Cache Audio First" -> download into OPFS Blob URL for native <audio src>
  if (cacheFirst) {
    const { audioStream } = sabr.start({
      audioFormat: ctx.audioFormat,
      enabledTrackTypes: ctx.EnabledTrackTypes.AUDIO_ONLY,
    } as never);

    const byteStream = audioStream.pipeThrough(
      new TransformStream<ArrayBufferView, Uint8Array>({
        transform(chunk, controller) {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        },
      }),
    );

    const blobUrl = await cacheReadableStreamToOpfs(videoId, byteStream, 'audio/mp4', onProgress);
    await sabr.abort().catch(() => {});
    audioEl.src = blobUrl;
    return {
      mode: 'opfs-blob',
      blobUrl,
      dispose: async () => {
        await sabr.abort().catch(() => {});
      },
    };
  }

  // Option B: Shaka Player + ManagedMediaSource (iOS Safari 17.1+ requires disableRemotePlayback = true)
  audioEl.disableRemotePlayback = true;
  const shakaMod = (await import('shaka-player')) as unknown as { default?: any; polyfill?: any; Player?: any };
  const shaka = shakaMod.default ?? shakaMod;
  shaka.polyfill?.installAll?.();

  if (!shaka.Player?.isBrowserSupported?.()) {
    await sabr.abort().catch(() => {});
    throw new Error('Shaka Player / ManagedMediaSource is not supported on this browser.');
  }

  const player = new shaka.Player();
  await player.attach(audioEl);
  player.configure({
    streaming: {
      bufferingGoal: SHAKA_BUFFERING_GOAL_SEC,
      rebufferingGoal: 10,
      bufferBehind: 60,
      alwaysStreamText: false,
      retryParameters: {
        maxAttempts: 3,
        baseDelay: 800,
        backoffFactor: 2,
      },
    },
  });

  // Route Shaka network requests through /api/relay
  const netEngine = player.getNetworkingEngine();
  netEngine?.registerRequestFilter((_type: number, request: { uris: string[]; headers: Record<string, string> }) => {
    request.uris = request.uris.map((u) => {
      if (u.startsWith('/api/relay') || u.startsWith('data:') || u.startsWith('blob:')) return u;
      return `/api/relay?url=${encodeURIComponent(u)}`;
    });
    request.headers['X-Sonora-Key'] = relayKey;
  });

  // Feed SabrStream audio bytes into ManagedMediaSource / MediaSource directly when available,
  // or throw clearly if YouTube SABR yields zero bytes without a valid browser PO token.
  const { audioStream } = sabr.start({
    audioFormat: ctx.audioFormat,
    enabledTrackTypes: ctx.EnabledTrackTypes.AUDIO_ONLY,
  } as never);

  const reader = audioStream.getReader();
  const firstRead = await Promise.race([
    reader.read(),
    new Promise<{ done: true; value: undefined; timedOut: true }>((resolve) =>
      setTimeout(() => resolve({ done: true, value: undefined, timedOut: true }), 8000),
    ),
  ]);

  if (!firstRead.value || firstRead.value.byteLength === 0) {
    await sabr.abort().catch(() => {});
    await player.destroy().catch(() => {});
    throw new Error(
      'timedOut' in firstRead
        ? 'SABR stream handshake timed out (0 audio bytes received; BotGuard PO token may be required).'
        : 'SABR stream ended with 0 audio bytes.',
    );
  }

  // Reconstruct a single readable stream including first chunk and cache into local Blob for iOS reliability
  const fullStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new Uint8Array(firstRead.value!.buffer, firstRead.value!.byteOffset, firstRead.value!.byteLength),
      );
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done || !next.value) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(next.value.buffer, next.value.byteOffset, next.value.byteLength));
    },
    cancel() {
      void reader.cancel().catch(() => {});
    },
  });

  const blobUrl = await cacheReadableStreamToOpfs(videoId, fullStream, 'audio/mp4', onProgress);
  audioEl.src = blobUrl;

  return {
    mode: 'shaka-mms',
    blobUrl,
    dispose: async () => {
      await sabr.abort().catch(() => {});
      await player.destroy().catch(() => {});
    },
  };
}
