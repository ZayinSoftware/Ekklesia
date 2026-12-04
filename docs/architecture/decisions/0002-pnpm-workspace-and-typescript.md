# 0002: pnpm workspace and strict TypeScript

- Status: Accepted
- Date: 2026-07-12

## Context

The platform needs atomic cross-package changes, reproducible installs, independent package
builds, and guardrails that do not force every surface onto one framework.

## Decision

Use a pnpm workspace with one committed lockfile and `workspace:` ranges for internal packages.
Use Turborepo for task ordering and local caching. Standardize production packages on strict
TypeScript and native ESM, with separate Node, browser, and React Native base configurations. Use
Biome and Vitest for the initial repository quality gates.

Node 24 LTS and pnpm 11.12 are pinned for Phase 1. Package exports are the supported cross-package
API; aliases may not expose another package's private `src` tree.

## Alternatives

Polyrepos would slow coordinated contract changes. npm and Yarn workspaces are viable but do not
match the selected pnpm workflow. A universal browser-oriented TypeScript configuration was
rejected because server and native packages have different resolution and library requirements.

## Consequences

Repository-wide changes are straightforward, while package manifests and automated checks must
prevent monorepo convenience from becoming hidden coupling. Remote cache and independent-release
automation are deferred until they solve an observed need.

## Migration implications

Packages can move to separate repositories later because consumers use package names and public
exports instead of filesystem aliases.
