---
updated: 2026-11-03
status: scoped, not started — upstream cloned, no build attempted
owner-node: U3 (JARVIS-PRIME) until a STREAM room exists
---

# StreamFX port (Bingus the Wizard's OBS effects)

**Ask (2026-11-03, William):** StreamFX is "no longer working, not updated in over three years";
start a clone / fork caught up to the latest OBS Studio.

**What is true on this machine (2026-11-03).** OBS is 33.0.1 on Qt 6.11.1, a user-level install at
`C:/Users/wills/obs-studio`. StreamFX is NOT installed: no file under the OBS folder, ProgramData or
AppData, and the live collection `STREAM 2026 V3` references no StreamFX source or filter id. The
loaded plugins that cover its main uses: Composite Blur 1.6.1 (blur), 3D Effect (3D transform),
Advanced Masks 1.6.1 (dynamic mask), Stroke Glow Shadow 1.5.3 (SDF effects), obs-shaderfilter
(custom shaders; 2.6.1 needed for OBS 33, staged at `C:/dev/Stream/obs-shaderfilter-2.6.1/`).

**Upstream.** `Xaymar/obs-StreamFX`, cloned shallow (50 commits) to `C:/dev/StreamFX`. Last code
commit 2023-10-05, README 2024-12-13; last release 0.12.0b299 (2023-07). Binaries went Patreon-only;
the public forks (FreeFX, xoxfaby, InspecteurKepler, wfjsw prebuilt) all stop at 0.12.0b299 and
reviewers report it broken on current OBS. No fork builds against OBS 30+. Submodules not fetched:
`cmake/clang`, `cmake/version`, `third-party/obs-studio` (pinned to a 2023 commit), `nlohmann-json`,
`msvc-redist-helper`, three NVIDIA Maxine SDKs (AR / VFX / AFX; optional, proprietary).

**Components** (`components/`): autoframing, blur, color-grade, denoising, dynamic-mask, ffmpeg
(encoders), mirror, nvidia, sdf-effects, shader, transform, upscaling, virtual-greenscreen. 42 .cpp
in `source/`, 542 KB. CMake ≥ 3.26, MSVC 2019+, Qt 6, libobs + obs-frontend-api from an OBS build
tree or SDK.

## Plan (sized; each line is a session)

1. **Decide the lane.** Fork under William's GitHub (`gh repo fork`, his click or his word: outward)
   vs. a private port. Pick the component subset: transform, blur, shader, sdf-effects, dynamic-mask,
   color-grade, mirror first; NVIDIA + ffmpeg encoders + upscaling last or never (SDK licences,
   NVENC already in OBS).
2. **Toolchain.** On this machine 2026-11-03: Visual Studio Build Tools 2026 with the C++ tools is present (vswhere), CMake is not on PATH (check the VS-bundled one under Common7/IDE/CommonExtensions before installing), Qt 6.11 not found, `gh` is logged in as WilliamFischer02. Needed: the OBS 33.0.1 source tree or the
   `obs-studio` release SDK (`obs-studio-33.0.1-windows-x64` dev package if published), Qt 6.11
   matching OBS's buildspec. Build upstream as-is against OBS 33 to get the real error list.
3. **Port.** Expected breakage: libobs API removed/renamed since 30 (graphics `gs_*` signatures,
   `obs_source_info` fields, deprecated `obs_data_*` helpers, frontend API changes), Qt 6.11 (QString
   / QRegExp leftovers, `QAction` moves), MSVC 2022 warnings-as-errors, the `patches/obs-studio`
   folder which patches a 2023 OBS tree and will not apply. Component by component, blur and
   transform first since those are what he reaches for.
4. **Package.** Zip layout `obs-plugins/64bit/StreamFX.dll` + `data/obs-plugins/StreamFX/`, install
   into the user-level OBS. Verify in the OBS log, then a filter on a test scene.

## Not doing
- Building tonight: stream in an hour and nothing in the collection depends on it.
- Fetching the NVIDIA Maxine SDK submodules without William's word (proprietary, large).
- Creating a public fork repo without his word (outward-facing).
