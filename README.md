<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ekklesia-logo-dark.svg">
  <img src="docs/assets/ekklesia-logo.svg" alt="" width="88" height="88">
</picture>

# Ekklesia

Ekklesia is an open-source platform for running a church's day-to-day work from one place. You install
it on your own server. It gives you one sign-in, one Dashboard and one set of permissions, and you add
a module for each job, such as digital signage, announcements or a calendar.

> [!WARNING]
> **Ekklesia is pre-release software under active development.** It is not yet ready for general production deployment. Interfaces, data formats and installation steps may change between releases without a migration path. Do not rely on it for data you cannot afford to lose.
>
> **Security issues:** please report them privately; see [SECURITY.md](SECURITY.md). Do not open public issues for vulnerabilities.

## What it does today

- **Dashboard:** works on phones, tablets and computers, in light and dark, with your church's name and
  logo.
- **Accounts and access:** roles, access given directly, and a page that shows what someone can do and
  why.
- **Screens:** open a page in the browser of any TV or computer, and pair it from the Dashboard with the
  six-digit code it shows.
- **Modules:** the owner installs, updates and removes them from the Dashboard.
- **Email:** sent through your own mail server, set up in the Dashboard.
- **Setup in the browser:** one line on a new server, and the rest on your phone. The same page moves
  everything to another server.
- **Backups:** encrypted, made every night to a network share, with a weekly check that the newest one
  restores. One recovery kit, a page to print or keep as a file, brings everything back on a new server.
- **Installer:** the same work in the terminal. It installs, upgrades and rolls back, gets HTTPS
  certificates, and works with a proxy you already run.
- **Updates:** the owner updates Ekklesia and its modules from the Dashboard. The server makes a backup
  first, and puts the version before back by itself if anything is wrong.
- **Security audit:** a sealed, signed record of sign-ins and access changes.

**Not there yet:** inviting other people to sign in. The [roadmap](docs/product/ROADMAP.md) says what
comes when.

## Modules

Each module is its own repository, with its own versions. An owner installs one in the Dashboard, under
Settings → Discover.

| Module | What it is for | State |
| --- | --- | --- |
| [Signage](https://github.com/ZayinSoftware/Signage) | What is on each screen, and when | Working; an early version is out |
| [Announcements](https://github.com/ZayinSoftware/Announcements) | Writing, scheduling and publishing announcements | Working; an early version is out |
| [Calendar](https://github.com/ZayinSoftware/Calendar) | One-time and repeating events, public or internal | Working; an early version is out |

People, scheduling, media, groups and chat, check-in and a website builder are planned.

## Set it up

You need a computer that stays on, with nothing else on it:

- Ubuntu 22.04 or later, or Debian 12 or later, 64-bit;
- 6 GB of memory and 12 GB of free disk space;
- for backups, a shared folder on your network storage, with its address and login. It can wait.

1. **Run one line on it.** It installs what is missing, checks the newest release's signature before any
   of that release's code runs, and shows a QR code
   ([what it does, step by step](deploy/README.md#setup-in-the-browser)).

   ```bash
   curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash
   ```

2. **Scan the code** with a phone on the same network, or open the link on a computer there. The page
   asks for a few things and does the rest, in about ten minutes.
3. **Keep the recovery kit** it gives you. If the server is ever lost, run the same line on a new one:
   the kit and your backups bring everything back.

For now a new installation is reached on your own network or VPN only. The
[deployment guide](deploy/README.md) has everything else: installing in the terminal, upgrades, and
[a trial without host names](deploy/README.md#trying-it-on-your-own-network-reached-by-its-address-alone).
Each release's [notes](https://github.com/ZayinSoftware/Ekklesia/releases) begin with what has not been
tried yet.

## Build a module

A module owns its data, its permissions and its screens, and lives in its own repository. You don't need
a copy of this one.

- Start from the [module template](https://github.com/ZayinSoftware/Ekklesia-Module-Template), a small
  working module to rename.
- Read the [module development guide](docs/module-development/README.md) for everything a module can do.
- The `@ekklesia/*` packages are on npm. Until the first full release, install them by version or with the
  `next` tag, such as `@ekklesia/module-sdk@next`.

Modules are trusted code: they run inside the server, not in a sandbox. Read the
[security model](docs/development/security.md) before you install one you didn't write.

## Work on Ekklesia itself

You need Node.js 24 LTS, pnpm 11.12, and Docker with Compose.

```bash
git clone https://github.com/ZayinSoftware/Ekklesia.git
cd Ekklesia
pnpm install --frozen-lockfile

# Settings for your own machine only. Each file holds one database role's connection.
cp .env.example .env
cp .env.migrations.example .env.migrations
cp .env.audit.example .env.audit
cat >> .env <<EOF
EKKLESIA_IDENTITY_BASE_URL=http://localhost:3000
EKKLESIA_IDENTITY_TRUSTED_ORIGINS=http://localhost:3000
EKKLESIA_IDENTITY_SECRET=$(openssl rand -base64 32)
EOF

pnpm infrastructure:up     # PostgreSQL and object storage, in Docker
pnpm migrations:apply      # creates the database's tables
pnpm identity:create-initial-owner -- --email you@example.org
pnpm api:start             # then open http://localhost:3000
```

- `pnpm doctor` checks your setup and says what is wrong with it.
- `pnpm verify` runs every check that needs no database. Run it before you open a pull request.

[Repository workflow](docs/development/repository-workflow.md) explains these commands and the rest.

| Folder | What is in it |
| --- | --- |
| `core/` | Accounts, permissions, the database, modules, displays and the audit |
| `apps/api/` | The server |
| `surfaces/shell/` | The Dashboard and the display page |
| `packages/` | The `@ekklesia/*` packages modules are built with |
| `deploy/` | The installer, the production image and the deployment guide |
| `docs/` | Most of the documents below |

## Documentation

| To | Read |
| --- | --- |
| Install, back up, upgrade or recover an installation | [Deployment guide](deploy/README.md) |
| Set up a screen that runs on its own | [Display kiosk](deploy/display-kiosk.md) |
| Build a module | [Module development](docs/module-development/README.md) |
| Understand how it fits together | [Platform architecture](docs/architecture/platform-architecture.md) and [repository boundaries](docs/architecture/repository-boundaries.md) |
| Know why something is the way it is | [Architecture decisions](docs/architecture/decisions/README.md) |
| Know what is protected, and what isn't | [Security model](docs/development/security.md) |
| Look up a part of the server | [API](docs/development/api.md), [identity](docs/development/identity.md), [authorization](docs/development/authorization.md), [email](docs/development/email.md), [database roles](docs/development/database-roles.md) and [security audit](docs/development/security-audit.md) |
| Test a change, or make a release | [Testing](docs/development/testing.md) and [releases](docs/development/releases.md) |

## Progress and plans

- [Releases](https://github.com/ZayinSoftware/Ekklesia/releases): what is in each version.
- [Development progress](docs/development/progress.md): what has been built so far, in detail.
- [Roadmap](docs/product/ROADMAP.md), [design](docs/product/DESIGN.md) and
  [principles](docs/product/PRINCIPLES.md): where it is going, and why.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Report bugs and ideas as
[issues](https://github.com/ZayinSoftware/Ekklesia/issues), and security problems privately, as
[SECURITY.md](SECURITY.md) says.

## License

Ekklesia is licensed under the **GNU Affero General Public License, version 3 or any later version**
(SPDX `AGPL-3.0-or-later`). The full text of version 3 is in [LICENSE](LICENSE). Its source is
available to you under the terms of that license.

> Ekklesia is free software: you can redistribute it and/or modify it under the terms of the GNU
> Affero General Public License as published by the Free Software Foundation, either version 3 of
> the License, or (at your option) any later version.
>
> Ekklesia is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even
> the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero
> General Public License for more details.
>
> You should have received a copy of the GNU Affero General Public License along with Ekklesia. If
> not, see <https://www.gnu.org/licenses/>.

Section 13 of the license adds an obligation for network use: if you modify Ekklesia and run your
modified version for users who interact with it remotely over a network, your version must offer
those users the opportunity to receive its Corresponding Source.

Official Ekklesia modules, published by the Ekklesia project, are licensed under `AGPL-3.0-or-later`
as well. Each module's own repository declares its license. The module template declares it in its
`package.json`, so a module started from the template begins with the same license.
