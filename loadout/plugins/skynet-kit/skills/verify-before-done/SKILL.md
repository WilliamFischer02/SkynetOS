---
name: verify-before-done
description: "Run the repo's real build, test and lint commands and report exactly what passed, failed or went unchecked. Use before saying any code change is done, fixed or ready."
---

# Verify before done

A change is not finished because it looks right. It is finished when the repo's own checks ran against it and you read what they printed. This procedure finds those checks, runs them, and produces an honest statement of what is and is not known.

## 1. Find the real commands

Do not guess `npm test`. Look, in this order, and stop as soon as you have a build, a test and a lint/typecheck command (or have established that one does not exist).

1. **Project instructions.** `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`, `README.md`. If one names a single gate command (`npm run verify`, `make check`, `just ci`), that is the command. Use it.
2. **CI workflows.** `.github/workflows/*.yml`. The `run:` steps of the job that gates pull requests are the ground truth for what "green" means. Copy them, do not paraphrase them.
3. **Manifests**, whichever exist:
   - `package.json`: read the `scripts` block, or run `npm run` to list them. Check the lockfile to choose the runner: `package-lock.json` means npm, `pnpm-lock.yaml` means pnpm, `yarn.lock` means yarn, `bun.lockb` means bun.
   - Gradle: `.\gradlew.bat tasks --all` (PowerShell) or `./gradlew tasks --all` (Git Bash). The usual gate is `check`, which runs tests plus configured linters.
   - CMake: `cmake --list-presets` and `ctest --list-presets`. With presets: `cmake --preset <name>`, `cmake --build --preset <name>`, `ctest --preset <name> --output-on-failure`.
   - `Makefile` / `justfile` / `Taskfile.yml`: read the target names; look for `test`, `check`, `lint`, `ci`.
   - Python: `pyproject.toml` (`[tool.pytest.ini_options]`, `[tool.ruff]`, `[tool.mypy]`), `tox.ini`, `noxfile.py`.
   - Rust: `cargo build`, `cargo test`, `cargo clippy -- -D warnings`, `cargo fmt --check`.
   - .NET: `dotnet build`, `dotnet test` against the `.sln`.
4. **Nothing found.** Say so. Do not invent a command. Ask how the project is checked, or state that only manual inspection was possible.

## 2. Decide the scope

- Default: run the full gate. It is the only thing that proves nothing else broke.
- If the full gate takes more than about ten minutes, run the narrowest relevant subset first (one test file, one package, one Gradle module), fix what it shows, then run the full gate once at the end.
- If the full gate cannot run here (needs a device, a secret, a licence, another machine), run everything that can run and record the rest as not verified.
- A change to build config, dependencies, or shared types always gets the full gate. No subset.

## 3. Run and read

- Run from the repo root unless the manifest lives elsewhere.
- Run each command to completion. Do not cut it off because the early output looks fine.
- Check the exit code, not the last line. PowerShell: `$LASTEXITCODE`. Git Bash: `$?`. A pipeline such as `cmd | Select-Object -Last 20` reports the exit code of the last stage, so capture output to a file or read the code before piping.
- Read the summary counts. "0 tests ran", "no tests found", or a count lower than last time is a failure of the check, not a pass.
- Read warnings that are new since your change. A new deprecation or type warning in a file you touched is yours.
- If the change has a visible effect (UI, CLI output, a file written), exercise it once for real. Tests passing and the feature working are different claims.

## 4. When something fails

- Quote the failure verbatim: the failing test name, the assertion or error line, and the file:line. Do not summarise an error message into your own words.
- Decide whether it is yours. Check with `git stash list` and `git status` what is uncommitted, then compare against the base: if the same test fails on the base branch in a clean checkout or in the last CI run (`gh run list --branch main --limit 3`), it is pre-existing. Say that, with the evidence.
- Fix what is yours and rerun the same command. A rerun that passes without a code change means the test is flaky; say so rather than counting it as a pass.
- Never make a check pass by deleting it, skipping it, loosening an assertion to match wrong output, or adding an ignore comment, unless the user agreed to that specific change.

## 5. Report

End with a block in this shape. Every line is something you observed in this session.

```
Verified:
  <command>  -> exit 0, <N> tests passed
  <command>  -> exit 0
Failed:
  <command>  -> <test name>: <verbatim error line> (<file>:<line>)
Not verified:
  <thing>    -> <why it could not be run here>
```

Rules for the wording:
- "Passes" means you ran it and saw exit 0 after your last edit. An edit after the run voids the run.
- "Should work" is not a status. Either it was run or it is under "Not verified".
- If nothing could be run, the first sentence of the report says exactly that.

## Done when

- [ ] Build, test and lint/typecheck commands were located from files in the repo, not assumed
- [ ] Each was run to completion after the final edit, and its exit code was read
- [ ] Test counts are non-zero and plausible
- [ ] Every failure is quoted verbatim with file:line and attributed (mine / pre-existing / flaky)
- [ ] The report lists what was not verified and why
- [ ] No check was weakened to get to green
