The HEVC decoder from [@hevcjs/core](https://github.com/lid-labs/hevc.js) 1.10.0 (MIT): `dist/wasm/hevc-decode.*`
and the chunk behind `dist/decoder-entry.js`. Copied in rather than installed because the package
doesn't let those files be imported, and the rest of it (turning HEVC into H.264 in the browser,
which loses quality) isn't wanted. Used by `src/lib/hevc/`.
