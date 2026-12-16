# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues in the **private** repo `rbmp-taiwan/dependency-policy-internal`. Use the `gh` CLI for all operations.

**This repo is public.**

- Pass `-R rbmp-taiwan/dependency-policy-internal` to every `gh issue` command. Without it, `gh` targets this public repo. Never create or comment on issues here.
- PR titles, PR bodies, PR comments, commit messages and committed files are public. Refer to a ticket only by its link or `rbmp-taiwan/dependency-policy-internal#<n>`; never copy ticket or spec content into them.

## Conventions

- **Create an issue**: `gh issue create -R rbmp-taiwan/dependency-policy-internal --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view -R rbmp-taiwan/dependency-policy-internal <number> --comments`, filtering comments by `jq` and also fetching labels.
- **List issues**: `gh issue list -R rbmp-taiwan/dependency-policy-internal --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create -R rbmp-taiwan/dependency-policy-internal --parent <parent> ...`, or `gh issue edit -R rbmp-taiwan/dependency-policy-internal <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/rbmp-taiwan/dependency-policy-internal/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `gh issue comment -R rbmp-taiwan/dependency-policy-internal <number> --body "..."`
- **Apply / remove labels**: `gh issue edit -R rbmp-taiwan/dependency-policy-internal <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close -R rbmp-taiwan/dependency-policy-internal <number> --comment "..."`

`gh pr` commands take no `-R`: PRs live in this repo. `gh issue` commands always take `-R rbmp-taiwan/dependency-policy-internal`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

Issues and PRs live in different repos, so their numbers overlap. A bare `#42` in a ticket or spec is an issue in `rbmp-taiwan/dependency-policy-internal`; in a PR or commit here it is a PR in this repo. Write `rbmp-taiwan/dependency-policy-internal#42` when referring to a ticket from this repo.

## When a skill says "publish to the issue tracker"

Create a GitHub issue in `rbmp-taiwan/dependency-policy-internal`.

## When a skill says "fetch the relevant ticket"

Run `gh issue view -R rbmp-taiwan/dependency-policy-internal <number> --comments`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create -R rbmp-taiwan/dependency-policy-internal --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/rbmp-taiwan/dependency-policy-internal/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/rbmp-taiwan/dependency-policy-internal/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children (`gh issue list -R rbmp-taiwan/dependency-policy-internal --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit -R rbmp-taiwan/dependency-policy-internal <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment -R rbmp-taiwan/dependency-policy-internal <n> --body "<answer>"`, then `gh issue close -R rbmp-taiwan/dependency-policy-internal <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
