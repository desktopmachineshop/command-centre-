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

## Nothing private on GitHub

Before creating or commenting on an issue or pull request, here or in any other repository, take
out private details. The same goes for commit messages, docs and test data. Treat GitHub as
public, and get it right first time: editing keeps the old text in the history.

- Out: names of customers, suppliers and contacts (people and companies), emails, phone numbers,
  addresses, prices, quantities, order, quote, RFQ and invoice numbers, credentials, and quotes
  from emails or chats. Say what kind of thing it was instead ("a supplier's purchase order").
- Fine: task and proposal ids, file names, error messages, and what an agent's run cost.
- Use invented names in tests and examples (the Odoo fake has some, e.g. Jane Doe).

The server does this for the issues and comments the Software Lead files
(`apps/server/src/public-text.ts`, called from `apps/server/src/code.ts`). Any new action that
posts text to GitHub must go through it too.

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
