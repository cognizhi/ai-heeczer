# Plan 13 — Developer experience

- **Status:** Active
- **Owner:** DevEx Engineer
- **Last reviewed:** 2026-04-28
- **PRD:** §26, §12.13, §12.21
- **ADR:** ADR-0007, ADR-0010

## Goal

Make the repo trivially easy to clone, bootstrap, test, and contribute to.

## Checklist

### Makefile (PRD §12.13)

- [x] Targets: `bootstrap`, `format`, `lint`, `unit-test`, `integration-test`, `contract-test`, `parity-test`, `ui-test`, `migration-test`, `benchmark-smoke`, `test`, `build`, `release-dry-run`, `docs`, `clean`. `make test` now includes the real byte-equal SDK parity gate. (PR #1; parity gate wired Apr-2026)
- [x] Help target `make help` lists every target with one-line description. (PR #1)
- [x] Idempotent `bootstrap` detects existing toolchains, refreshes Rust stable, and installs `cargo-audit` / `cargo-deny` when missing.
- [x] `make security-ci` mirrors the Rust security CI jobs by fresh-installing `cargo-audit` / `cargo-deny` into a temp root before running the scans.
- [x] `make cbindgen` Makefile target added. (session Apr-2026)

### Toolchain pinning

- [x] `rust-toolchain.toml` tracks the current Rust stable channel.
- [x] `.nvmrc`. (PR #1)
- [x] `.python-version` + `uv.lock`. (`.python-version` at repo root and in `bindings/heeczer-py/`; `uv.lock` in `bindings/heeczer-py/`, session Apr-2026)
- [x] `go.work` linking `bindings/heeczer-go` and `examples/go` created. (session Apr-2026)
- [x] Maven properties pinned. (plugin versions extracted to `<properties>` in `pom.xml`, session Cat-3)

### Examples

- [x] `examples/` cross-language quickstarts indexed by [`examples/README.md`](../../examples/README.md). Every per-language quickstart submits the same canonical [`examples/event.json`](../../examples/event.json) for an apples-to-apples comparison. (Original bullet read `examples/quickstart/`; the shipped layout puts the index at `examples/README.md` instead of a `quickstart/` subdir, so per-language quickstarts can sit at `examples/<lang>/`.)
- [x] `examples/node/`, `examples/python/`, `examples/go/`, `examples/java/` plus the in-tree Rust example at `bindings/heeczer-rs/examples/quickstart.rs` (`cargo run -p heeczer --example quickstart`).
- [x] `examples/langgraph/`, `examples/google-adk/`. (session Apr-2026; README files added as part of plan 0011)
- [x] `make example-node`, `make example-python`, `make example-go`, `make example-rust`, `make example-java`, and `make examples-smoke` Makefile targets added. (session Apr-2026)
- [x] Examples smoke-tested in CI. (`examples-smoke` job in `ci.yml`, session Cat-3)

### README

- [x] Comprehensive root README satisfying every bullet in PRD §12.12 (CI badges, quickstart `heec score` command, SDK table, contributing/security links). (session Apr-2026)
- [x] CI badge, release badge, license badge, security badge. (session Apr-2026)

### Local containers

- [x] `docker-compose.dev.yml` brings up ingestion service + PostgreSQL + dashboard for local dev. (session Apr-2026)
- [x] `services/heeczer-ingest/Dockerfile.dev` and `dashboard/Dockerfile.dev` created. (session Apr-2026)
- [x] Per-SDK local test-stack foundations are split into [plan 0016](0016-local-sdk-test-stacks.md), with shared compose fragments, smoke fixtures, helper scripts, and Make targets under `start-test-*`, `stop-test-*`, `reset-test-*`, `logs-test-*`, `ps-test-*`, and `smoke-test-*`.
- [x] `make start-test-<sdk>` prints the started stack's localhost UI/API/ingest/dashboard URLs and ports after compose comes up. (session Apr-2026)

### Local CLI (`heec`, ADR-0010)

- [x] `make cli-install` builds and installs `heec` into `~/.cargo/bin`. (PR #1)
- [x] `make cli-smoke` runs `heec schema validate`, `heec score`, and `heec diff` against shipped fixtures and exits non-zero on any drift. (PR #1)
- [x] `heec fixtures list` + `heec fixtures show <NAME>` walk the embedded fixture tree (`include_dir!`). (commit 13d75f1)
- [x] README quickstart includes `heec score examples/event.json` as the first thing a contributor runs. (session Apr-2026)

### Editor configs

- [x] `.editorconfig` with per-language indent rules. (session Apr-2026)
- [x] `.vscode/extensions.json` and `.vscode/settings.json` created. (session Apr-2026)
- [x] `.devcontainer/` for codespaces. (`devcontainer.json` + `post-create.sh`, session Cat-3)

## Acceptance

- `make bootstrap && make test` works on a clean clone in a Linux container.
- DevEx smoke job in CI runs the same.
