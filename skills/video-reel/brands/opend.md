# OpenD video guidelines

`product: "opend"`. Read with the master `video-reel` skill.

## What OpenD is

An open-source, self-hosted documentation platform: DITA docs sites with per-reader filtering,
context-sensitive help, PDF publications and a web editor. Viewers are technical writers and the
people who run docs for a product. That line is orientation, not a fact you may put in a video:
everything shown comes from the checks below.

There is no hosted service any more: the managed sites, opend.app and docs.opend.app were shut
down on 9 December 2026, and the OpenD MCP tools with them. Never show or mention sign-up, plans,
prices, managed sites or the account panel.

## Where facts come from

OpenD's own docs, the DITA project in `site/` of the public repository
[desktopmachineshop/OpenD](https://github.com/desktopmachineshop/OpenD), on its default branch.
Find topics under `site/topics/` (`start/`, `authoring/`, `editor/`, `help/`, `pdf/`,
`hosting/`) and read them with this task's research tools (raw files from GitHub) or ask Dave.

- Every button, tab, menu name and message must appear in a topic you read. Use its exact
  words ("Show the page for", "Update and publish").
- Topics under `next/`, anything marked "Coming soon", and topics about the managed service
  (managed sites, the fleet, `opend.app` addresses) are not features.
- Source refs are the file's path, like `opend:site/topics/editor/editor-publish.dita`.

## What may be shown

- Demo sites and a local `opend preview` of the docs only. Never a customer's site, reader list,
  email address or token.
- Captures of the editor use the `opend-demo` signed-in profile on the worker (`authProfile`)
  when it exists; otherwise use a local preview or ask Dave.

## Voice

Second person, plain and helpful, like a writer showing another writer a shortcut. Spell out
"D-I-T-A" for TTS when it matters, and say "Open D on GitHub" rather than reading out the URL.

## Brand kit

Placeholder colours and fonts until Dave confirms the real ones (docs/VIDEO.md, open questions).
Copy this into the spec's `brand` unchanged:

```json
{ "name": "OpenD", "colours": { "primary": "#1f6feb", "background": "#0d1b2a", "text": "#ffffff", "accent": "#ffb703" }, "fonts": { "heading": "Inter", "body": "Inter" } }
```

## Call to action

One action: get OpenD on GitHub, `github.com/desktopmachineshop/OpenD`, where the guide for what
the video showed is in `site/`.
