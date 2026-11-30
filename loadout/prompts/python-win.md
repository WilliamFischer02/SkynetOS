# Python on this Windows machine (JamCrammer, StatPopperLIVE tools, GalacticImmersionMod tools)

- System Python is 3.14.3. The command is `python` (or `py`); `python3` is not the right name here even where docs say so.
- Wheels pinned for older Pythons may not exist on 3.14 (StatPopperLIVE: CI pins `playwright==1.47.0` on Python 3.12, locally use a current Playwright).
- Set `PYTHONIOENCODING=utf-8` when a script prints non-ASCII to the console.

JamCrammer (PySide6 desktop app, setuptools, `requires-python >=3.11`)
- Use the repo venv at `.venv` (built by `scripts\setup.ps1`); call `.venv\Scripts\python.exe -m pytest` etc. rather than the system interpreter. `run.bat` launches the GUI.
- Gate: `ruff check .`, `mypy` (strict on `jamcrammer/core` and `jamcrammer/platform`, pydantic plugin), `pytest`. There is no build step and no CI.
- Tests marked `live` need the real game window; do not run them unattended.
- All dependencies are pinned exactly in `pyproject.toml`; change a pin deliberately, never with a blanket upgrade.
- No magic numbers in code: values live in `config.yaml` or `profiles/*.yaml`. Those, plus `captures/` and `data/`, are gitignored machine state moved with `scripts/sync_state.py export|import`, never through git.
- Screen-only automation: pixels in, OS mouse/keyboard out. No memory reading, packets or patching; never store or type credentials.
- On the laptop work on the local branch `laptop` and do not push or merge changes touching Jamaa Derby or Best Guess.
- Ask before pushing.

StatPopperLIVE
- `python tools/build_site.py` regenerates `site/` and `vercel.json`; `--check` exits 1 when they are stale. Details in the web-site pack.

GalacticImmersionMod (Battlefront II 2017 HUD mod; Frosty Editor 1.0.6.3, no compiled code)
- Asset pipeline via `py src\tools\*.py`: `layout_wireframe.py`, `render_svg.py`, `check_crisp.py`, `png_to_dds.py` (BC7_UNORM_SRGB, 1 mip). Every shipped texture must pass `check_crisp.py`; never resample a raster.
- The `.fbproject` is opaque: record every Frosty edit in `src/frosty/ASSET_MAP.md`. The `.fbmod` files in `build/` are exported from Frosty by hand, not by a script.
- Frosty cannot add code, shaders or new EBX types; do not plan around them. Stay on Frosty 1.0.6.3.
