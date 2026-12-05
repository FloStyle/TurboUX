// The live host in the React bundle: `globalThis.TurboUIAssets.liveHost`. src/main.js calls
// `liveHost.create(bridge)` with a LegacyBridge (host.ts) and gets a LiveHostApi. The other
// entries are for the browser tests.
import { createLiveHost, liveProjectOf } from './host.ts';
import { linkFrame, PageLink, LINK_LIMITS } from './protocol.ts';
import { liveSeedLayout, liveGraphOf } from './layout.ts';
import { playUrl, safePath } from './ids.ts';

export type { LegacyBridge, LiveHostApi, CanvasHooks } from './host.ts';
export const liveHost = { create: createLiveHost, liveProjectOf, linkFrame, PageLink, LINK_LIMITS, liveSeedLayout, liveGraphOf, playUrl, safePath } as const;
