# Commit quilt

Turn your last 6 months of git history into a poster: each project folder is a thread, each commit is one stitch. You get two images, one for an Instagram story (1080×1920) and one for a LinkedIn post (1080×1350).

It runs on your machine, needs only Node 18+ and git, and sends nothing anywhere. It reads commit hashes, dates and author emails from `git log`, and nothing else.

## Run it

```sh
curl -fsSLO https://raw.githubusercontent.com/the-abraar/TRACON/main/extras/commit-quilt/commit-quilt.mjs
node commit-quilt.mjs ~/code
```

Point it at the folder that holds your repos. Each top-level folder inside becomes a thread; the biggest four are drawn and the rest are grouped as "other".

| Option | What it does |
|---|---|
| `--months 12` | Cover a different number of months (default 6) |
| `--author you@example.com` | Count only commits by this email (default: your global `git config user.email`) |
| `--all-authors` | Count everyone's commits, including cloned open-source repos |
| `--hide-names` | Label threads "thread 1", "thread 2" instead of folder names (use this before posting client work) |
| `--out posters` | Folder to write the images to (default: here) |

PNGs need `rsvg-convert` (`brew install librsvg`). Without it you get SVGs, which open in any browser.

## Or ask your coding agent

Paste this into Claude Code, Codex or any agent that can run commands:

> Make me a commit quilt poster. Download https://raw.githubusercontent.com/the-abraar/TRACON/main/extras/commit-quilt/commit-quilt.mjs into a temp folder and read it first. Then find the folder where I keep my git repos, and run it on that folder with `--out ~/Desktop/commit-quilt`. If it finds no commits, check which email I commit with and pass `--author`. Ask me before using real folder names; if any of them are client or employer names, use `--hide-names`. Then show me both PNGs and draft a short LinkedIn caption from the numbers it prints.

## Made with TRACON

[TRACON](https://github.com/the-abraar/TRACON) watches your AI coding agent sessions on one radar screen and lets you answer their questions from your phone. If your quilt has a big autumn burst, that's probably when the agents moved in.
