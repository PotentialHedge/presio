# Changelog

## [4.1.0](https://github.com/PotentialHedge/presio/compare/v4.0.0...v4.1.0) (2026-12-31)


### Features

* a guide that lets agents make a presentation from scratch ([#215](https://github.com/PotentialHedge/presio/issues/215)) ([f94d34e](https://github.com/PotentialHedge/presio/commit/f94d34e4a0a2221d8487705fba24437b521605f2))
* **controller:** show keyframes on the current slide, next slide and thumbnails ([#216](https://github.com/PotentialHedge/presio/issues/216)) ([951b636](https://github.com/PotentialHedge/presio/commit/951b636f375bf3002fe7fa2566305914ef1de600))


### Bug Fixes

* bring Umami back on Cloudflare ([#218](https://github.com/PotentialHedge/presio/issues/218)) ([c37630a](https://github.com/PotentialHedge/presio/commit/c37630ad0c42886028f2c9bebc1ab5761946b099))

## [4.0.0](https://github.com/PotentialHedge/presio/compare/v3.2.0...v4.0.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* a server set up with Supabase can't run this version. Login tokens from Presio 3 stop working.

### Features

* accounts of our own, in the same database, instead of Supabase ([#202](https://github.com/PotentialHedge/presio/issues/202)) ([bfdd8ed](https://github.com/PotentialHedge/presio/commit/bfdd8eda6585f60653cc71abdbce3933a516afd9))
* every version of a shared deck gets its own file ([#200](https://github.com/PotentialHedge/presio/issues/200)) ([31aaf41](https://github.com/PotentialHedge/presio/commit/31aaf415851f90ea942784e7581ac9926195d4ba))
* import accounts from Presio 3 ([#206](https://github.com/PotentialHedge/presio/issues/206)) ([b1c69a2](https://github.com/PotentialHedge/presio/commit/b1c69a263032bffcc3b9629325ba4c5f889a761c))
* limits per visitor and nightly backups on Cloudflare ([#210](https://github.com/PotentialHedge/presio/issues/210)) ([9be9a68](https://github.com/PotentialHedge/presio/commit/9be9a6807d36f8df6b0a3b80c51d83064c04ef22))
* live sessions over WebSockets, on Cloudflare too ([#208](https://github.com/PotentialHedge/presio/issues/208)) ([01eee38](https://github.com/PotentialHedge/presio/commit/01eee38e5170a28bc9c0e93b68d1e6a2422c185d))
* serve presio.ch and presio.xyz from Cloudflare ([#211](https://github.com/PotentialHedge/presio/issues/211)) ([be8aa8b](https://github.com/PotentialHedge/presio/commit/be8aa8bcd181a71e377fb8ec6815aa880301905f))
* stream decks from the page to storage, up to 50 MB on Cloudflare too ([#209](https://github.com/PotentialHedge/presio/issues/209)) ([4e8eba0](https://github.com/PotentialHedge/presio/commit/4e8eba0421d86ff4efe82a64f23e2673191ef136))


### Bug Fixes

* import accounts the old server confirmed by itself as unconfirmed ([#207](https://github.com/PotentialHedge/presio/issues/207)) ([3cbe19a](https://github.com/PotentialHedge/presio/commit/3cbe19abcea5ac75896ee7a723137e045a9bc5ef))
* set accounts up on the first request, so the Worker can be deployed ([#205](https://github.com/PotentialHedge/presio/issues/205)) ([6b89858](https://github.com/PotentialHedge/presio/commit/6b898584841ca41fa6d3bb00838d53fe00181a6a))

## [3.2.0](https://github.com/PotentialHedge/presio/compare/v3.1.0...v3.2.0) (2026-12-30)


### Features

* ask for a reload after breaking updates, and recover decks that stop loading ([#192](https://github.com/PotentialHedge/presio/issues/192)) ([d641bfb](https://github.com/PotentialHedge/presio/commit/d641bfb1cfd921f405ab9f1a7b99c5f394392600))
* pull request previews on Cloudflare, and a mail domain for accounts ([#199](https://github.com/PotentialHedge/presio/issues/199)) ([324bc97](https://github.com/PotentialHedge/presio/commit/324bc97922257e7554beb8c7393bb5524a2f5262))
* run Presio on Cloudflare Workers, and move staging there ([#193](https://github.com/PotentialHedge/presio/issues/193)) ([0c2f44b](https://github.com/PotentialHedge/presio/commit/0c2f44b23b1fe3b191a7f013451dfc1a5f9c1df9))
* uploads, checks and MCP on Cloudflare, with D1 and R2 ([#198](https://github.com/PotentialHedge/presio/issues/198)) ([37e2902](https://github.com/PotentialHedge/presio/commit/37e2902893247330dd8a37d4c437a8e52f64dabb))


### Bug Fixes

* keep deck names out of analytics, and fullscreen off where it can't work ([#188](https://github.com/PotentialHedge/presio/issues/188)) ([e16909f](https://github.com/PotentialHedge/presio/commit/e16909fe70e8faa9134610927fc7ee62bafda0f5))

## [3.1.0](https://github.com/PotentialHedge/presio/compare/v3.0.0...v3.1.0) (2026-12-15)


### Features

* ⌥←/⌥→ jump between a deck's sections ([eb3acab](https://github.com/PotentialHedge/presio/commit/eb3acabfa1b2e70da7b88568936a34f83618b2c9))
* controller links that sign in, screen wake lock, zoom shown to the audience ([#172](https://github.com/PotentialHedge/presio/issues/172)) ([d085c58](https://github.com/PotentialHedge/presio/commit/d085c58094d6ed4295bdaeeab2a43667db0b9f71))
* handout links — share a deck for anyone to page through alone ([#182](https://github.com/PotentialHedge/presio/issues/182)) ([c7b1022](https://github.com/PotentialHedge/presio/commit/c7b1022f5af8362f44a00123f6ac916412b76b77))
* **media:** keyframes for videos and HTML animations; no placeholder flash on slide change ([#178](https://github.com/PotentialHedge/presio/issues/178)) ([76db3d2](https://github.com/PotentialHedge/presio/commit/76db3d20d671d9cdba6853efaa38230d8ac4b47a))
* **vscode:** Open in Presio button in the preview ([8679ec6](https://github.com/PotentialHedge/presio/commit/8679ec609766c311de9e51fd7257595b7603162a))
* **vscode:** open Presio decks in the preview by default ([8bd0a87](https://github.com/PotentialHedge/presio/commit/8bd0a87b3e60e7a60605364ba4000fe2952d5117))
* **vscode:** preview Presio decks in VS Code with Presio's renderer ([2539114](https://github.com/PotentialHedge/presio/commit/25391149c698b6ca424695e11a4eae678f234386))
* **vscode:** resizable notes and thumbnails panels ([4a9f0c1](https://github.com/PotentialHedge/presio/commit/4a9f0c192a2cd580ce3799ca8b4236a28c219ea4))
* **vscode:** trackpad pinch and ⌘-scroll zoom; notes panel opens only for decks with notes ([#180](https://github.com/PotentialHedge/presio/issues/180)) ([71c5411](https://github.com/PotentialHedge/presio/commit/71c541149b50de6f9b26cd8eab58cb74a1c98dcd))


### Bug Fixes

* **vscode:** hover outlines an off toggle instead of filling it; drop the status bar slide number ([64a62ed](https://github.com/PotentialHedge/presio/commit/64a62ed0a51985ce776aacb20d37da186d30da6d))
* **vscode:** one toggle style for the footer, with an on state unlike hover ([c8af710](https://github.com/PotentialHedge/presio/commit/c8af710dadaf59e4233605742f071239e092fa7c))
* **vscode:** plugin settings changes reach the plugins; footer layout ([059a63c](https://github.com/PotentialHedge/presio/commit/059a63c2cf4e28514757678d7beada55c7de655f))


### Performance Improvements

* instant slide switching, zero-flash atomic swap, progressive loading, and fast VS Code preview ([#185](https://github.com/PotentialHedge/presio/issues/185)) ([df105c8](https://github.com/PotentialHedge/presio/commit/df105c8ad6a67852c317c4c2fcb48b8d3dfb6fde))
* render slides ahead, background stills, and stop copying the whole PDF per attachment ([#183](https://github.com/PotentialHedge/presio/issues/183)) ([18525cd](https://github.com/PotentialHedge/presio/commit/18525cdf7843ab0d30a6b79f53ffbec99843a5f7))

## [3.0.0](https://github.com/PotentialHedge/presio/compare/v2.0.0...v3.0.0) (2026-11-16)


### Features

* **analytics:** Umami error tracking ([#166](https://github.com/PotentialHedge/presio/issues/166)) ([ee63359](https://github.com/PotentialHedge/presio/commit/ee633599cdd3ee573452a674d85980c8ab590ba4))
* **deploy:** retire the Let's Encrypt resolver and monitor origin certs ([#122](https://github.com/PotentialHedge/presio/issues/122)) ([fe8d86a](https://github.com/PotentialHedge/presio/commit/fe8d86a5115da1597942d5c1e364a609ddc11d75)), closes [#64](https://github.com/PotentialHedge/presio/issues/64)
* **drawing:** Apple Pencil support and PR 125's tools on the plugin system ([#135](https://github.com/PotentialHedge/presio/issues/135)) ([8656053](https://github.com/PotentialHedge/presio/commit/865605309e7a9ca12945c0b87be3473b2b63bec8))
* **media:** animation previews, loading spinner, compact bar and Sync ([#169](https://github.com/PotentialHedge/presio/issues/169)) ([7b28ce0](https://github.com/PotentialHedge/presio/commit/7b28ce00baf2f13058b70b6a572b4dd64a0039f2))
* **media:** HTML animations, synced or played by each viewer ([#168](https://github.com/PotentialHedge/presio/issues/168)) ([0e8ce26](https://github.com/PotentialHedge/presio/commit/0e8ce269dbfcb767b8bcfa6d564a9dc928af5637))
* **media:** share what the presenter changes on an HTML animation ([#170](https://github.com/PotentialHedge/presio/issues/170)) ([72fe086](https://github.com/PotentialHedge/presio/commit/72fe086ac836dcd2656557b32d1ea2e1cf347e82))
* plugin system v2 — agent-built plugins, ?plugins= trust prompt, palette, audience input ([#150](https://github.com/PotentialHedge/presio/issues/150)) ([1cc6f8f](https://github.com/PotentialHedge/presio/commit/1cc6f8f88744627cc612ec2b95f4b14e54c08e86))
* plugins ([#130](https://github.com/PotentialHedge/presio/issues/130)) ([85c629b](https://github.com/PotentialHedge/presio/commit/85c629b0963db61e4f19437715423cc41e1ed965))
* **plugins:** presio.history, a per-deck edit history, with the drawing plugin on it ([#131](https://github.com/PotentialHedge/presio/issues/131)) ([3fc1551](https://github.com/PotentialHedge/presio/commit/3fc1551b7e1e943282a47724fc98992ee781fab6))
* **presentation:** share a local deck opened in another browser ([#167](https://github.com/PotentialHedge/presio/issues/167)) ([8cbb95a](https://github.com/PotentialHedge/presio/commit/8cbb95a2ac03bb1d6504a669adbf877ffc9e4df5))
* **share:** offer to end a synced deck when the cap blocks a share ([6e35cba](https://github.com/PotentialHedge/presio/commit/6e35cbaafa3229bdc66acef8be53e89b06f59d23))
* **viewer:** follow the presenter when a session is restarted ([4a2b7dd](https://github.com/PotentialHedge/presio/commit/4a2b7ddaf4ad653e0a330bb6c452e3a3187b3514))
* **viewer:** suggest the intended code for a mistyped join code ([a8ab895](https://github.com/PotentialHedge/presio/commit/a8ab895e320d51fa9b130b26d526853bdb9fdf05))


### Bug Fixes

* **analytics:** keep Supabase auth tokens out of Umami URLs ([abdfc0f](https://github.com/PotentialHedge/presio/commit/abdfc0f46d072bce1b850ed8190550e12a55ca13))
* **auth:** a real "check your email" step after signing up ([9566c17](https://github.com/PotentialHedge/presio/commit/9566c17c0c448a32aa2c335316dd5832ee120d2d))
* **client:** polyfill Iterator, URL.parse and friends for older Safari; add compat checks ([#147](https://github.com/PotentialHedge/presio/issues/147)) ([dadf0e4](https://github.com/PotentialHedge/presio/commit/dadf0e4b74ab3d78014b5cdc533c1fc2b0dc3ca7)), closes [#145](https://github.com/PotentialHedge/presio/issues/145)
* **client:** polyfill Uint8Array.toHex inside the pdf.js worker ([#146](https://github.com/PotentialHedge/presio/issues/146)) ([51e3fb9](https://github.com/PotentialHedge/presio/commit/51e3fb986eb1043f46739a0cdd801c20a2f280ad)), closes [#144](https://github.com/PotentialHedge/presio/issues/144)
* **deploy:** install busybox-extras so the cert-expiry responder has httpd ([#155](https://github.com/PotentialHedge/presio/issues/155)) ([9d4d91b](https://github.com/PotentialHedge/presio/commit/9d4d91b807da8a194a4d152030acaed4e4b992e8))
* join code QR, clean viewer links, recover from stale chunks ([#152](https://github.com/PotentialHedge/presio/issues/152)) ([024e934](https://github.com/PotentialHedge/presio/commit/024e934ee8fbf314ed7e9134b325196c0fadefe6))
* **share:** disable Sync for PDFs over the upload limit ([#134](https://github.com/PotentialHedge/presio/issues/134)) ([4f786c5](https://github.com/PotentialHedge/presio/commit/4f786c51dc7763d444883522c46f6a245ed58246))
* **viewer:** retry deck downloads the network drops ([465b716](https://github.com/PotentialHedge/presio/commit/465b716a784cc42d16fa9fad19f3858c703d4fa7))


### Performance Improvements

* **viewer:** let pdf.js range-load synced decks ([249903e](https://github.com/PotentialHedge/presio/commit/249903e54a478674394c3e80cdf0a3acb596cbf4))

## [2.0.0](https://github.com/benedict-armstrong/presio/compare/v1.1.0...v2.0.0) (2026-09-21)


### Features

* clickable PDF links, sharper slide canvases, and a minimal landing layout ([#113](https://github.com/benedict-armstrong/presio/issues/113)) ([1a25e3e](https://github.com/benedict-armstrong/presio/commit/1a25e3e134428827589c16fd2e15d570384ff50d)), closes [#94](https://github.com/benedict-armstrong/presio/issues/94) [#95](https://github.com/benedict-armstrong/presio/issues/95)
* **deps:** migrate to pdfjs-dist 6 ([#106](https://github.com/benedict-armstrong/presio/issues/106)) ([40b75e1](https://github.com/benedict-armstrong/presio/commit/40b75e127c89f903c71c6c2f71f924e2c425c261))
* **deps:** migrate to react-mosaic-component 7 ([#107](https://github.com/benedict-armstrong/presio/issues/107)) ([882ad3d](https://github.com/benedict-armstrong/presio/commit/882ad3d9213f5e57325b1134f09b04d2e909e10d))
* let local deploys rewrite share links to the machine's LAN address ([#68](https://github.com/benedict-armstrong/presio/issues/68)) ([8dac1e0](https://github.com/benedict-armstrong/presio/commit/8dac1e07ae23bc43c303a0216490d26a3db882cd))
* move HTTP rate limiting from the app to the Cloudflare edge ([#63](https://github.com/benedict-armstrong/presio/issues/63)) ([6271725](https://github.com/benedict-armstrong/presio/commit/627172535cdfa72c0412c6f02fdcff7790d29b1f))
* serve the app on presio.ch alongside presio.xyz ([#110](https://github.com/benedict-armstrong/presio/issues/110)) ([f09d9ae](https://github.com/benedict-armstrong/presio/commit/f09d9aea7fe612c56a9599bef445fccf31c26392))


### Bug Fixes

* **csp:** allow WebAssembly so syntax highlighting works on deployed origins ([29fd9e4](https://github.com/benedict-armstrong/presio/commit/29fd9e4bc9dd37f22f0798031ccca3f1c4bc9c77))
* **csp:** load the pre-paint theme script from a file, not inline ([#111](https://github.com/benedict-armstrong/presio/issues/111)) ([0c6e938](https://github.com/benedict-armstrong/presio/commit/0c6e9385a7a7b00234d9c9b0f1e367318cf35c63))
* **deploy:** keep the analytics and uptime hostnames routed across a move ([#114](https://github.com/benedict-armstrong/presio/issues/114)) ([6dd03b5](https://github.com/benedict-armstrong/presio/commit/6dd03b5788b71a1b2c331bd4b5953391caf8be2e))
* document a verification command that actually works ([#55](https://github.com/benedict-armstrong/presio/issues/55)) ([4399133](https://github.com/benedict-armstrong/presio/commit/439913397a3b6cff45e6a17f34ceed47f5f207fb))
* responsive controller chrome + clear the react-hooks lint errors ([#109](https://github.com/benedict-armstrong/presio/issues/109)) ([717b545](https://github.com/benedict-armstrong/presio/commit/717b545fa1a1d3fe2f0e611a460240bef2b800a6))


### Miscellaneous Chores

* release 2.0.0 ([bd8eb34](https://github.com/benedict-armstrong/presio/commit/bd8eb345c84c10c0dadf027a22e630b12772770e)), closes [#112](https://github.com/benedict-armstrong/presio/issues/112)

## [1.1.0](https://github.com/benedict-armstrong/presio/compare/v1.0.0...v1.1.0) (2026-08-25)


### Features

* build and smoke-test the image on PRs that touch it ([#52](https://github.com/benedict-armstrong/presio/issues/52)) ([71b9acb](https://github.com/benedict-armstrong/presio/commit/71b9acb33b91f771fcc2d6486e105e2db90d83da))
* make PR previews opt-in via /preview comment or label ([#48](https://github.com/benedict-armstrong/presio/issues/48)) ([71424a9](https://github.com/benedict-armstrong/presio/commit/71424a9be9996da8da05c0ad94c54878a65fd16d))
* version, gate and protect releases for self-hosters ([#33](https://github.com/benedict-armstrong/presio/issues/33)) ([ceb5677](https://github.com/benedict-armstrong/presio/commit/ceb5677b4cb4aba458ec4740c181440a910cc57c))


### Bug Fixes

* point the staging deploy at the real stack env file ([#38](https://github.com/benedict-armstrong/presio/issues/38)) ([7033745](https://github.com/benedict-armstrong/presio/commit/7033745fb62bc69bc5b37841208950cd16d95c32))
* verify staging is serving the commit that was just deployed ([#49](https://github.com/benedict-armstrong/presio/issues/49)) ([944aeab](https://github.com/benedict-armstrong/presio/commit/944aeab20b00816a87057f8c067ee4ac6b869afa))
* verify the staging deploy on the host, not through Cloudflare ([#51](https://github.com/benedict-armstrong/presio/issues/51)) ([76be752](https://github.com/benedict-armstrong/presio/commit/76be75253bcc8445c8ec7b1ab199055785ba396a))
