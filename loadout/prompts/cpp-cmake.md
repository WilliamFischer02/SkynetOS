# C++20 / CMake presets / MSVC (TruthQuestRetro, XRealMultiview)

- Both: C++20, extensions off, CMake >= 3.28 (4.4.2 installed), Visual Studio generator locally, warnings are errors, dependencies via pinned `FetchContent` only. `ninja` is not on PATH in Git Bash here, so use the Visual Studio presets locally; the Ninja presets (`win-ci`, `linux-ci`, `host-tools`) are for CI and WSL.
- Never add a dependency without a decision record (TQR: an ADR, nothing GPL/LGPL; XReal: `docs/decisions.md`, repo is GPL-3.0).
- Build trees are `build/<preset>/`. Never edit anything under `build/` (fetched deps live there too).

TruthQuestRetro (custom engine + Forge editor)
- Configure `cmake --preset win-debug`; build `cmake --build --preset win-debug --parallel 2`; test `ctest --preset win-debug` (2 jobs, excludes label `slow`).
- Never a bare `--parallel`: every project already compiles 8 files at once (`/MP8`), and the uncapped fan-out trips the machine's low-memory guard.
- Wrap every heavy build or test run: `& C:\dev\TruthQuestRetro\build-slot.ps1 { <command> }` (two slots; a gate takes both with `-All`). From a worktree call it by that main-checkout path.
- Gates with live status: `.\ci-run.ps1 -Lane msvc [-Build]` and `.\ci-run.ps1 -Lane gcc -Ref <ref>`; they write `build/ci-status/<lane>.json`.
- `win-debug` is the test gate. `win-dev` (`cmake --workflow --preset win-dev`) is the optimised everyday Forge at `build\win-dev\bin\RelWithDebInfo\forge.exe`; rebuild it after each landing with Forge closed. `win-ship` is the Release player + installer.
- Outputs: VS trees `build/<preset>/bin/<Config>/` (forge.exe, player.exe, pakbuild.exe, tqr_tests); Ninja trees `build/<preset>/bin/` with no config subfolder.
- No generator is named in the Windows presets: CMake takes the newest installed Visual Studio (2022 or 2026). Do not pin one in `CMakePresets.json`; use `CMakeUserPresets.json` if needed.
- MSVC-green is not GCC-green. Before a large branch merges run `.\gcc-check.ps1 -Ref <branch>` (WSL Ubuntu 24.04, GCC 13, `-Werror`, ASan+UBSan, preset `linux-ci`). UBSan `vptr` is off because the engine has no RTTI.
- WSL rules differ per machine: laptop uses `-Jobs 4` from the main checkout and `wsl --shutdown` afterwards; on the desktop NEVER `wsl --shutdown` (another distro hosts GitHub runners), use `wsl --terminate Ubuntu-24.04`.
- `engine/`: no exceptions, no RTTI (`/EHsc` and `/GR` are stripped globally), no SDL/sokol/OS includes; everything crosses `IPlatform` / `IRhi`. `player/` must not compile any `forge/` source (enforced in CMake). Static CRT.
- `CMAKE_CXX_SCAN_FOR_MODULES` is OFF on purpose; no `.ixx`/`.cppm`. `CMAKE_POLICY_VERSION_MINIMUM 3.5` exists so SDL2 configures under CMake 4; keep it.
- To list every warning in one pass: `$env:_CL_ = '/WX-'` then build. Do not disable `TQR_WARNINGS_AS_ERRORS`.
- Gameplay tunables come from def files, never constants; fixed 60 Hz sim step.
- CI (`ci.yml`, GitHub-hosted on `main`): jobs `linux` (ubuntu, `linux-ci`), `windows` (`win-ci`, Ninja, /Z7, sccache), `web` (Emscripten, informational). Pushes touching only `docs/**` or root `*.md` start no run; `wip/**` and `live/**` are ignored; a newer push cancels the older run.
- Actions minutes ran out on 2026-10-09: a run failing with "an Actions budget is preventing further use" is not a code verdict. The gate is then local: MSVC build + `ctest --preset win-debug` + `gcc-check.ps1` on the pushed commit.
- After a push, check the run (`gh run watch <id> --exit-status`); a real red run stops milestone work.

XRealMultiview (Win32/D3D desktop app)
- One command: `powershell -ExecutionPolicy Bypass -File scripts/build.ps1` (configure + build + tests, Debug). Flags: `-Config Release`, `-Clean`, `-NoTests`. Run it before every commit.
- Raw: `cmake --preset msvc`, `cmake --build --preset msvc-debug`, `ctest --preset msvc-debug`. The preset hard-codes `Visual Studio 17 2022`; with only VS 2026 installed the raw preset fails and `build.ps1` picks `Visual Studio 18 2026` itself.
- Tree is `build/msvc`. Tests are doctest in `tests/` against `xrmv_portable` (pure logic, no Win32/D3D). Keep platform code out of that library.
- Header-only deps are fetched with a fake `SOURCE_SUBDIR` so their own CMakeLists never run (CMake 4 rejects old minimums); follow that pattern for new ones.
- No CI. The agent cannot elevate: driver installs and anything under `C:\VirtualDisplayDriver\` go in a `scripts/*.ps1` for the user to run elevated.
- Code that changes the display layout must snapshot and restore it. Never claim hardware behaviour without probe output in `out/artifacts/` or a recorded user test.
