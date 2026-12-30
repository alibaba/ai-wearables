import _createWaftLite from './dist/waft-lite-wasm.js';

// The .data file (preloaded fonts/images/DSL templates) ships inside this
// package next to the WASM glue in dist/. Resolve it relative to THIS module so
// it is found wherever the package is installed, regardless of the host page's
// location. Emscripten requests the .data via locateFile with an empty prefix
// (unlike the .wasm, which it resolves via import.meta.url), so the path has to
// be supplied explicitly here.
const PACKAGED_ASSET_URL = new URL('./dist/waft-lite-wasm.data', import.meta.url).href;

// Same reasoning as PACKAGED_ASSET_URL: resolved against this module rather than the
// embedding page, so it is correct wherever the package is installed. Not routed
// through locateFile -- that hook exists for Emscripten's own assets, and a caller
// who overrides it to relocate the .wasm should not thereby lose the build stamp.
const BUILD_INFO_URL = new URL('./dist/build-info.json', import.meta.url).href;

// Short by design: this is a local file next to the glue, so any real delay means the
// host is not going to answer. Not configurable -- there is no version of "identify
// the build" that justifies making the caller wait.
const BUILD_INFO_TIMEOUT_MS = 2000;

// Stamped per variant when the package is assembled (build_wasm_browser.sh, Step
// 1.5); the source tree carries `false`, so a checkout never silently filters.
//
// In an essential-only build the C side already refuses to emit unmarked lines --
// waft_os_log_va drops them, and the raw printfs in the wasm platform layer and
// wasm-micro-runtime's console sink are compiled out. This is the last choke point
// anyway, and the one that catches output which never went through any of those: a
// third-party static library, or Emscripten's own runtime messages.
const ESSENTIAL_LOG_ONLY = /* WAFT:ESSENTIAL_LOG_ONLY */ true;

// Emscripten calls Module.print once per line of C stdout. The marker is the same
// "ess:" tag prefix WAFT_LOG_ESSENTIAL renders, spelled out here because this file
// cannot include the header that defines it -- WAFT_LOG_ESSENTIAL_PREFIX in
// framework/common/log/waft_log.h lists this site among the ones that must agree
// with it, and a rename that misses this one leaves the open package with a blank
// console rather than an error. Matched as a substring because a line can arrive
// with its level and tag split off by an interleaving write.
//
// LVGL's own output is exempt, and is recognisable because it leads with a level
// WORD where waft_os_log_impl renders a single letter ("[Warn]", not "[W]").
// hal/wasm/lv_conf.h deliberately leaves LV_LOG_PRINTF on: LVGL is upstream open
// source, so its lines name LVGL's files rather than anything of ours, and
// lv_image_set_src's "unknown image type" is the only signal a DSL author gets for
// a src the decoder rejects. The regex cannot collide with a waft line, whose own
// level letter comes first.
const LVGL_LINE_RE = /^\[(?:Trace|Info|Warn|Error|User)\]/;

function essentialOnlyPrint(line) {
  if (typeof line !== 'string') return;
  if (line.includes('[ess:') || LVGL_LINE_RE.test(line)) console.log(line);
}

/**
 * Reject if `promise` has not settled within `ms`. The timer is always cleared,
 * so a resolved boot leaves nothing pending behind it.
 */
async function withTimeout(promise, ms, onTimeout) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => {
            onTimeout?.();
            reject(new Error(
              `waft-lite-wasm: initialization did not complete within ${ms}ms. ` +
              'The usual cause is the WASM pthread pool failing to start -- check ' +
              'for worker or SharedArrayBuffer errors in the console. Pass ' +
              'initTimeoutMs to change or disable (0) this bound.',
            ));
          },
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export default async function createWaftLite(config = {}) {
  const { locateFile: userLocateFile, initTimeoutMs = 30000, ...rest } = config;

  // Fail here rather than deep inside the runtime. Without cross-origin
  // isolation SharedArrayBuffer is absent, the pthread pool cannot start, and
  // the symptom is a promise that never settles -- so check the one condition
  // that causes it and say so. Only an explicit `false` is a failure: the flag
  // is undefined outside a browsing context.
  if (typeof globalThis !== 'undefined' && globalThis.crossOriginIsolated === false) {
    throw new Error(
      'waft-lite-wasm: this page is not cross-origin isolated, so WASM pthreads ' +
      'cannot start. Serve it with "Cross-Origin-Opener-Policy: same-origin" and ' +
      '"Cross-Origin-Embedder-Policy: require-corp" (or "credentialless" if the ' +
      'page also loads cross-origin images).',
    );
  }

  // The .data always comes from inside this package; there is no override. A
  // caller-supplied locateFile takes over path resolution wholesale (it must then
  // resolve the .data itself, since Emscripten requests it with an empty prefix).
  rest.locateFile = userLocateFile || ((path, prefix) =>
    path.endsWith('.data') ? PACKAGED_ASSET_URL : prefix + path);

  // Last gate on C stdout for an essential-only package.
  //
  // printErr is deliberately left at Emscripten's default (console.error). C writes
  // nothing to stderr in this build -- the log sink is MOCK_ENABLE-only and the one
  // fputs in platforms/wasm/main.c targets a VFS file -- so printErr carries only
  // Emscripten's own fatal diagnostics, and a Release build has no -g and
  // ASSERTIONS off, so those are addresses and function indices rather than source
  // paths. Filtering it too would make a module that aborted during boot
  // indistinguishable from one that is merely slow.
  //
  // A caller-supplied print wins: an embedding page that brings its own sink has
  // opted into raw stdout, and by then the C-side gates have already removed the
  // framework's output.
  if (ESSENTIAL_LOG_ONLY && rest.print === undefined) {
    rest.print = essentialOnlyPrint;
  }

  let resolveReady;
  const readyPromise = new Promise((resolve) => {
    resolveReady = resolve;
  });
  rest._waftInitResolve = resolveReady;

  // Bound the whole boot, not just the framework handshake: when the worker
  // fails to start it is the glue's own promise that never settles. Without a
  // bound, an embedding page has no signal at all and has to invent its own
  // timeout -- and can then only guess at the cause.
  const booted = (async () => {
    const m = await _createWaftLite(rest);
    await readyPromise;
    return m;
  })();

  // Module.destroy is installed at the tail of wasm_init (see platforms/wasm/
  // main.c), so a boot that never got that far has nothing to tear down anyway:
  // if the pthread pool never started, there are no workers either. What does
  // leak is a boot that merely ran late and completes after we already rejected,
  // so adopt and destroy it when it lands. Armed only from the timeout path --
  // attaching this unconditionally would destroy every healthy module. The
  // rejection handler keeps a late failure from becoming an unhandled rejection,
  // since after the timeout nothing else awaits `booted`.
  let mod;
  try {
    mod = initTimeoutMs > 0
      ? await withTimeout(booted, initTimeoutMs, () => {
          booted.then(
            (m) => { try { m.destroy?.(); } catch { /* nothing useful to do here */ } },
            () => {},
          );
        })
      : await booted;
  } catch (e) {
    // Boundary line: the factory rejecting is the result the integrator receives,
    // and this is the last point where the package itself can say so.
    console.error('[waft-api] createWaftLite rejected: ' + (e && e.message ? e.message : e));
    throw e;
  }

  mod.setCorsProxy = (prefix) => {
    mod.ccall('waft_download_set_cors_proxy', null, ['string'], [prefix]);
  };

  // Build provenance, so a consumer can identify the artifact it is actually running
  // instead of trusting the package version -- which names a release, not a build, and
  // is identical between a published tarball and any local build of the same version.
  // `channel` is what separates those two.
  //
  // Bounded, and every failure collapses to null. This runs after the boot timeout
  // above has already been satisfied, so an unbounded await here would put the
  // factory's promise right back in the state that bound exists to prevent: a host
  // that accepts the connection and never answers would hang createWaftLite() for
  // good. A build stamp is a diagnostic, and no diagnostic is worth a boot that never
  // settles. withTimeout rejects with an initialization-specific message, which is
  // fine only because it is caught here and never reaches the caller.
  try {
    mod._buildInfo = await withTimeout(
      (async () => {
        const res = await fetch(BUILD_INFO_URL);
        return res.ok ? await res.json() : null;
      })(),
      BUILD_INFO_TIMEOUT_MS,
      () => {},
    );
  } catch {
    mod._buildInfo = null;
  }

  // Latest per-category status snapshots reported from C via
  // waft_report_status(). Push consumers pass `onWaftStatus` in the config;
  // pull consumers (automation) read the cache through this getter.
  mod._waftStatus = mod._waftStatus || {};
  mod.getWaftStatus = (category) =>
    category === undefined ? { ...mod._waftStatus } : mod._waftStatus[category];

  // Load all images under a local directory into the virtual FS so DSL pages
  // can reference them as res://<relative-path>. Requires the built-in dev
  // server (which implements GET /local-images); returns the loaded names.
  mod.loadImageAssets = async (dirPath) => {
    if (typeof dirPath !== 'string' || !dirPath) {
      throw new TypeError('loadImageAssets: dirPath required');
    }
    const listRes = await fetch(`/local-images?dir=${encodeURIComponent(dirPath)}`);
    if (!listRes.ok) {
      throw new Error(
        `loadImageAssets: listing failed (HTTP ${listRes.status}). ` +
        'Requires the built-in dev server (tnpx @ali/waft-lite-wasm-open); ' +
        'otherwise write files via Module.FS.writeFile.',
      );
    }
    const { files } = await listRes.json();

    // A traversal segment means the dev server handed us something it should
    // never produce, so say so rather than quietly returning a shorter list.
    const unsafe = files.filter((rel) => rel.split('/').includes('..'));
    if (unsafe.length) {
      throw new Error(`loadImageAssets: refusing unsafe path(s): ${unsafe.join(', ')}`);
    }

    // Fetch concurrently -- one directory can hold hundreds of images, and
    // awaiting each in turn made the cost N sequential round trips. Bounded so a
    // large directory cannot open an unreasonable number of sockets at once.
    const CONCURRENCY = 8;
    const fetched = new Array(files.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, files.length) }, async () => {
        for (let i = next++; i < files.length; i = next++) {
          const rel = files[i];
          const fileRes = await fetch(
            `/local-images/file?dir=${encodeURIComponent(dirPath)}&rel=${encodeURIComponent(rel)}`,
          );
          if (!fileRes.ok) {
            throw new Error(`loadImageAssets: fetching "${rel}" failed (HTTP ${fileRes.status})`);
          }
          fetched[i] = new Uint8Array(await fileRes.arrayBuffer());
        }
      }),
    );

    // Writes stay sequential and in listing order: FS.writeFile is synchronous,
    // so there is nothing to overlap, and a stable order keeps the result
    // reproducible.
    const names = files.map((rel, i) => {
      const target = '/internal/img/' + rel;
      mod.FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
      mod.FS.writeFile(target, fetched[i]);
      return rel;
    });
    console.info('[waft-api] loadImageAssets ' + dirPath + ' -> ' + names.length + ' file(s) written');
    return names;
  };

  // Nothing to install for the camera, and that is deliberate: the host page is the
  // camera service here. Its Module.onCameraRequest hook needs no wiring (it rides
  // ...rest onto the Emscripten Module like every other config key), and it reports
  // back through the wasm_camera_on_* exports — see README → Camera.

  // Boundary line, the success twin of the rejection logged above: names the
  // artifact the integrator now holds, which the package version alone cannot.
  const bi = mod._buildInfo;
  console.info('[waft-api] createWaftLite resolved — ' + (bi
    ? 'v' + (bi.version || '?') + ' ' + (bi.variant || '?') + '/' + (bi.channel || '?') +
      ' wasm=' + (bi.wasmSha256 || '?')
    : 'build stamp unavailable, artifact unidentified'));

  return mod;
}
