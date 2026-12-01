# Command Centre: notes for Claude

## Merging pull requests (standing permission from Dave)

This is Dave's private app; he is its only user. Dave has given standing permission for Claude to
merge its own pull requests without asking, once they are ready:

- CI is green on the PR's current head (`check` and `docker`; `windows` may be skipped);
- the PR has no merge conflict with the default branch;
- there are no unresolved review comments or requested changes.

Merge with a merge commit (not squash) into the default branch, which is `ccr-fa6f7f74-51z3o9`,
not `main`. Mark a draft PR ready for review first. Tell Dave what was merged, in one or two lines.

This permission covers PRs Claude opened for Dave's requests. It does not cover PRs from anyone
else, and it does not lift the rules against skipping tests, force-pushing shared branches or
rewriting history.

## Checks

`pnpm typecheck`, and `TEST_DATABASE_URL=postgres://… pnpm test` (see docs/SETUP.md). Run them
before pushing.

## Settings live in Settings

Every user-facing setting goes on the Settings page (`apps/web/src/pages/Settings.tsx`), in one of
its tabs (`SETTINGS_TABS`, routed as `#/settings/<tab>`), never on a page of its own or tucked into
the feature's page:

- Add it to the tab it belongs to; if none fits, add a tab (keep tab names short, one word if
  possible). If a tab gets long, split it with headed cards rather than a new page.
- A feature page may link to its settings (a gear button or a "set this up first" link going to
  `#/settings/<tab>`), but the controls themselves live only in Settings.
- When moving a setting, keep its old address working (redirect to the tab) and update the help
  topics (`docs/topics`, `docs/help-contexts.yaml`, then `pnpm --filter @cc/web help-topics`).
- Exceptions: accounts and credentials stay on the Accounts page (`#/accounts`); per-business
  roles and policies stay on the Businesses page (`#/org`).
