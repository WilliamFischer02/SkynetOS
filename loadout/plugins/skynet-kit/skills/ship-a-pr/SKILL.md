---
name: ship-a-pr
description: "Branch, commit in small steps, push and open a GitHub pull request with gh, using a what/why/verified/risks body. Use when the user asks to commit, push or open a PR."
---

# Ship a PR

Only run this when the user has asked for a commit, a push, or a pull request. Opening a PR is outward-facing; do not do it on your own initiative. Merging is never part of this procedure.

## 0. Preconditions

- The work is verified. Run the repo's gate first and have the result ready for the PR body.
- `git status --short --branch` and `git diff --stat` show only changes that belong to this task. Files you did not change are someone else's work in progress: leave them unstaged and mention them.
- Follow the repo's own conventions (CLAUDE.md, CONTRIBUTING.md, recent `git log --oneline -15`) where they differ from the defaults below.

## 1. Branch

- Never commit to the default branch. Find it: `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`.
- If you are on it, create a branch before committing: `git switch -c <name>`. Uncommitted changes come with you.
- Name: `<type>/<short-kebab-summary>`, optionally with an issue number: `fix/142-null-session-id`, `feat/board-undo-stack`, `chore/bump-electron`. Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `ci`. Lowercase, no spaces, under 50 characters.
- If a branch for this work already exists, stay on it.

## 2. Commits

- One logical change per commit. A commit should be describable without the word "and".
- Separate mechanical changes (renames, formatting, generated files) from behaviour changes so the reviewer can skim the first and read the second.
- Stage by path, not `git add -A`: `git add <path> <path>`. Then `git diff --staged` and read it. This is the last look before it becomes history.
- Never stage secrets or local config: `.env`, credential files, `*.local.json`, key files. If one appears in `git status`, stop and tell the user.
- Message: `type(scope): imperative summary` in 72 characters or fewer. Add a body only when the why is not obvious from the diff. Match the style in `git log`.
- For a multi-line message, write it to a file under the session scratch directory and use `git commit -F <file>`. This avoids quoting trouble in both PowerShell and Git Bash.
- If a commit hook fails, read its output and fix what it reports, then commit again as a new commit. Do not skip hooks.

## 3. Push

- First push: `git push -u origin <branch>`. Later pushes: `git push`.
- If the push is rejected because the remote moved, `git pull --rebase` only when the branch is yours alone and the rebase is clean; otherwise stop and ask. Do not overwrite remote history.

## 4. Open the PR

Write the body to a file, then create the PR from it. Use this template; delete nothing, write "none" where a section is empty.

```markdown
## What
<one or two sentences: the change, in plain terms>

## Why
<the problem or request this answers. Closes #<n> if it resolves an issue>

## How verified
- `<command>` -> <result, with counts>
- <manual check performed, if any>
- Not verified: <what could not be run, and why>

## Risks
<what could break, what to watch after merge, anything needing a follow-up>
```

Commands:

```
gh pr create --base <default-branch> --title "<type(scope): summary>" --body-file <path-to-body.md>
```

- Title follows the same format as a commit subject.
- Add `--draft` when the work is incomplete, the gate is not green, or the user asked for early eyes.
- Link issues in the body with `Closes #12` (resolves on merge) or `Refs #12` (related only). For an issue in another repo: `Closes Goob-Entertainment-Co/<repo>#12`.
- Mention a person with `@login` only when the user asked for them to be notified. Write roles and placeholders without the `@`.
- If a PR already exists for the branch (`gh pr view` succeeds), push to it and update the body with `gh pr edit --body-file <path>` instead of creating another.

## 5. Check it

- `gh pr view --json url,state,isDraft,mergeable --jq .` and give the user the URL.
- `gh pr checks` to see the CI state. `gh pr checks --watch` blocks until checks finish. CI runs on self-hosted runners in `Goob-Entertainment-Co`; a check that sits queued for many minutes usually means the runner is offline, which is a thing to report, not to wait out.
- If a check fails, read it with `gh run view <run-id> --log-failed`, fix it on the same branch with a new commit, and push. Do not rewrite pushed commits to hide the red run.
- Keep the "How verified" section true: update it if later commits change what was run.

## Hard limits

- Do not merge, enable auto-merge, approve, or close a PR unless the user explicitly says to for that PR, in this conversation.
- Do not force-push, do not delete remote branches, do not push to the default branch.
- Do not bypass hooks, required checks, or branch protection. If one blocks you, report what it said.
- Do not open PRs against repos other than the one you were asked to work in.

## Done when

- [ ] Work is on a non-default branch with a conventional name
- [ ] Each commit is one logical change, staged by path, with the staged diff read
- [ ] No secrets, local config, or unrelated files are in the diff
- [ ] The PR exists with all four body sections filled in truthfully
- [ ] Issues are linked with `Closes` or `Refs`
- [ ] `gh pr checks` was read and its state reported
- [ ] The user has the PR URL and has been told it is waiting on them to merge
