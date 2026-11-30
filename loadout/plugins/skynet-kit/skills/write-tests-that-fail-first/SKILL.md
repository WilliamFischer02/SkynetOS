---
name: write-tests-that-fail-first
description: "Pick the right test level, write a test that fails for the right reason, then make it pass. Use when adding a feature, fixing a bug or covering code that has no tests."
---

# Write tests that fail first

A test you have never seen fail proves nothing: it may be asserting on nothing, running against the wrong code, or not running at all. The failing run is the evidence that the test can detect the thing it is for.

## 1. Choose the level

Pick the lowest level that can actually observe the behaviour.

| Behaviour lives in | Test level | Speed |
| --- | --- | --- |
| A pure function, parser, reducer, validator, calculation | Unit | milliseconds |
| Two or three modules working together, a database query, a file format round trip | Integration | under a second or two |
| Process boundary: IPC, HTTP, CLI invocation, UI flow | End-to-end / smoke | seconds |

Decision rules:
- Logic bug: unit test at the function that held the bug.
- Wiring bug (right pieces, connected wrong): integration test across that seam. A unit test with mocks on both sides would have passed while the bug existed.
- Keep end-to-end tests few: one happy path per user-visible flow. Do not test every branch through the UI.
- Follow the repo: find how existing tests are laid out (`test/`, `__tests__/`, `src/test/`, `*.test.ts`, `*Test.kt`, `test_*.py`) and which runner the manifest and CI use. Put the new test where its neighbours are and copy their style.

## 2. Write the failing test

1. Name the behaviour in one sentence: "resume returns null when the node has no stored session".
2. Write one test for that sentence. Arrange, act, assert; one behaviour per test.
3. Assert on the observable result: return value, state change, file written, message sent. Not on internal calls.
4. Run only that test and **watch it fail**:
   - Vitest: `npx vitest run <file> -t "<name>"`
   - Jest: `npx jest <file> -t "<name>"`
   - Gradle: `.\gradlew.bat test --tests "<Class>.<method>"`
   - CTest: `ctest --preset <preset> -R <name> --output-on-failure`
   - pytest: `pytest <file>::<test> -x`
5. Read the failure message. It must fail **for the right reason**: the assertion on the missing behaviour, with a message that would tell a stranger what broke. A failure from an import error, a typo, or a missing fixture is not the red you want; fix the test until the assertion is what fails.

For a bug fix, the failing test is the reproduction of the bug. Write it before touching the fix.

## 3. Make it pass

- Write the smallest change that turns the test green. Run the single test again.
- Then run the whole test file, then the repo's full gate. A new test passing while an old one breaks is not progress.
- Refactor only on green, rerunning after each step.
- If the code already exists and the test passes on first run, prove the test works: temporarily break the behaviour (invert the condition, return a wrong constant), confirm the test goes red, then restore it and confirm `git diff` shows no leftover.

## 4. Tests that can pass on nothing

Check each new test against this list. Any hit means it is not protecting anything.

- No assertion, or assertions only inside a callback, loop, or `if` that may never execute.
- An async test that does not `await` or return its promise: it finishes before the assertion runs.
- Asserting on the mock instead of the code: `expect(mock).toHaveBeenCalled()` as the only check, or asserting a value the test itself set up.
- A `try`/`catch` that swallows the failure, or an expected-throw test with no "fail if it did not throw".
- Assertions too loose to fail: `toBeTruthy()` on an object, `not.toBeNull()` where the value matters, `length > 0` where the content matters.
- A snapshot accepted without reading it.
- The test is filtered out, skipped, or in a file the runner's glob does not match. Confirm the runner's count went up by one.
- The expected value was copied from the current output rather than worked out from the requirement.

## 5. Naming

- The name states the behaviour and the condition: `returns null when node has no stored session`, `rejects board with duplicate node ids`. Not `test1`, `works`, `handles edge case`.
- A reader of the failure list alone should know what broke.
- Group by unit under test; match the repo's existing convention for `describe`/class/module naming.

## 6. Fixtures

- Build the smallest input that exercises the behaviour, inline in the test where it fits. A reader should see why this input matters.
- Use builder functions with defaults (`makeNode({ id: "a" })`) rather than large shared fixture objects that every test half-depends on.
- Each test creates its own state and cleans it up. No dependence on test order.
- Files: use the runner's temp directory or `os.tmpdir()` plus a unique name, and remove them in teardown. Never write into the repo tree or a real user directory. Use path joining, not hardcoded separators.
- Control time, randomness, and network: fake clock, seeded RNG, local stub server. A test that sleeps is a test that will flake on a loaded CI runner.
- Mock at the boundary you own (your HTTP client wrapper), not deep inside third-party libraries.

## 7. Code that resists testing

Hard-to-test code is usually logic tangled with I/O. In order of preference:

1. **Extract the decision.** Move the logic into a pure function that takes data and returns data; leave a thin shell doing the I/O. Unit test the function.
2. **Inject the dependency.** Pass the clock, filesystem, process spawner, or client as a parameter with the real one as default. Test with a fake.
3. **Characterise first.** For legacy code you must change but do not understand, write a test pinning its current output for a few inputs, then change it under that net.
4. **Go up a level.** If the seam cannot be made cheaply, cover it with one integration or smoke test.
5. **State it.** If it truly cannot be tested here (hardware, UAC prompt, third-party service), say so explicitly, describe the manual check performed, and do not write a test that pretends.

Do not restructure large areas just to enable a test without the user's agreement; propose it.

## Done when

- [ ] The test is at the lowest level that can observe the behaviour, placed and styled like its neighbours
- [ ] It was seen failing on the assertion, for the right reason, before the change
- [ ] It passes after the change, and the full gate passes
- [ ] It survives the "can pass on nothing" list, and the runner's test count increased
- [ ] The name states behaviour and condition
- [ ] It owns its state, uses no real time, network, or user directories
- [ ] Anything left untested is named, with the reason
