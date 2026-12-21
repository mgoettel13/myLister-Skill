# Install MyLister for Codex, Dot or OpenClaw

Install or update the generic `lister` Skill on the computer that runs its Node client. The source repository is [mgoettel13/myLister-Skill](https://github.com/mgoettel13/myLister-Skill).

**Reusable keys are a local preview.** Hosted staging is unavailable for this mode. Install the approved client, verify discovery and report hosted access as pending. Use only synthetic data in the isolated local test environment. Never send a preview key to a live endpoint or change production. Existing account-wide installations keep their current setup.

## 1. Find the execution host and skills directory

Identify the host, OS user, active agent/profile, and whether commands run locally, remotely, or in a container. Use the host's current skill catalog and configuration to locate its skill roots. Read only the relevant configuration fields; do not print entire configuration files, which may contain secrets.

### Dot

1. Use the user's **connected personal computer** for this local skill. If it is not connected, direct the user to their dot's profile in the ChatGPT desktop app: **Computers → Your computer → Allow access**. Keep that computer online with the app open. These requirements are documented in [Dot computer access](https://learn.chatgpt.com/docs/dots/computers-and-apps).
2. Inspect the local task's available skills and their file locations. Use a confirmed, writable personal skill root. Do not install into a bundled plugin cache or system skill directory.
3. For a local Codex task coordinated by Dot, the documented user root is `~/.agents/skills` (`%USERPROFILE%\.agents\skills` on Windows); install into its `lister` child directory. A project-only alternative is `<project>/.agents/skills/lister`. These are [Codex discovery locations](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills), not a promise of a separate universal Dot directory. Use a legacy location such as `~/.codex/skills` only when the actual runtime/catalog confirms it is loaded.
4. Refresh the local Skills view or start a fresh local task and confirm `lister` resolves to the installed `SKILL.md`. If the Dot runtime does not expose local skill discovery directly, have Dot delegate the request to a local Codex task on that same connected computer and give it the installed skill's absolute path. Verify that task loads it; installing on the cloud computer alone does not establish local discovery.

### OpenClaw

1. Identify the active Gateway/profile, agent workspace, and command execution host. For remote Gateways, install on the relevant remote host, not merely on the computer showing its dashboard.
2. Inspect the active configuration's agent workspace, state directory, and `skills.load.extraDirs`. Respect custom config/state locations; do not assume every profile uses `~/.openclaw`.
3. For just one agent, use a complete checkout at `<active-workspace>/skills/lister`. For a packaged install available to agents sharing this configuration, follow the archive instructions below. The package can stay in its installation folder. Workspace skills can shadow other copies with the same name. See [OpenClaw loading order](https://docs.openclaw.ai/tools/skills#loading-order).
4. If the agent has an explicit skills allowlist, add `lister` without replacing its other entries. Refresh discovery using the installed version's Skills controls, then use a fresh session to confirm the selected source. See [OpenClaw skills configuration](https://docs.openclaw.ai/tools/skills-config).

Before writing, check for existing copies of `lister`. Preserve local changes and update only the intended installation. Dot and OpenClaw may share a reusable key when the owner wants the same permissions and revocation for both. Keep private configuration folders separate.

## 2. Install the client

Check `node --version` and `npm --version` on the execution host, including inside the container if applicable. Use Node.js **22.13 or later**. On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`. Pick one path below.

### Prebuilt npm archive

Verify the approved archive and its release information. Start in a new private installation folder outside any existing project. Substitute the actual path to the archive.

```sh
npm install --prefix . /path/to/lister-skill-2.0.0.tgz
cd node_modules/lister-skill
```

This is the working directory for the commands below. The package includes compiled JavaScript and omits the TypeScript source. **Do not run `npm ci` or rebuild here.** Keep the parent `node_modules` tree intact so Node can resolve dependencies. Configure the host to load this package’s `SKILL.md` using its supported skill discovery mechanism. Verify discovery separately. If the host requires a standalone folder in a specific skill root, use the complete source path below instead.

**OpenClaw package setup.** Append the absolute path ending in `node_modules/lister-skill` to [`skills.load.extraDirs`](https://docs.openclaw.ai/tools/skills-config). Keep existing entries. Point only to this package, never the whole dependency folder. Agents using that configuration can discover the instructions. Configure any credentials separately on the intended execution host.

Run [`openclaw skills info lister --json`](https://docs.openclaw.ai/cli/skills) from the intended workspace. Check that `eligible` and `modelVisible` are true and `filePath` points to the installed package's `SKILL.md`. A different path means another copy won. If disabled, missing or shadowed, stop before entering a key. Confirm the intended copy and any access restrictions with the owner. Run `node dist/index.js help` from the verified `baseDir` and check for the reusable key and retry commands.

### Complete source checkout

Use a verified checkout of the requested revision in the intended `lister` folder. Before updating a Git installation, check the origin, local changes and current commit. Compare the remote `main` revision separately when online and authorized.

```sh
git status --short --branch
git rev-parse HEAD
git ls-remote --heads origin main
```

GitHub `main` can lag the preview. Confirm the intended commit includes the reusable-key client before relying on it. A package version alone cannot establish that. Do not replace a preview checkout with an older release. Only fast-forward a clean checkout when the requested update is verified. Preserve the private configuration folder.

From the complete source directory containing `src`, `package.json` and `package-lock.json`, run `npm ci` with development dependencies and lifecycle scripts enabled. The prepare script builds the client. Keep optional dependencies installed for Windows storage.

### Verify either installation

From the installed Skill directory, check the entry point and instructions without loading credentials.

```sh
node -e "const fs = require('node:fs'); for (const f of ['dist/index.js','SKILL.md']) if (!fs.existsSync(f)) throw Error('Missing ' + f)"
node dist/index.js help
```

The offline help should identify the reusable API key preview. If it only shows the older commands, check the installed revision before connecting. For Codex, follow the [local discovery instructions](https://developers.openai.com/codex/skills/). A workspace can link its `.agents/skills/lister` directory to the complete installed package.

Start a fresh task and verify which `SKILL.md` the host actually loads. Record its absolute path and the approved source revision or archive identifier. Copying the instructions alone leaves the client missing.

Maintainers with the Codex CLI can run `npm run test:package -- --codex` from the built source checkout. It installs the archive in a temporary folder, checks discovery in an isolated Codex profile and runs offline help through the workspace link. It leaves existing installations alone.

For the OpenClaw check, use a Node version supported by both clients. Set `MYLISTER_TEST_OPENCLAW` to the absolute path of a trusted installed `openclaw.mjs` and run `npm run test:package -- --openclaw`. The test uses a temporary profile, loads the package directly, checks for an older workspace copy and verifies that disabling the Skill hides it from the model. Tested with OpenClaw 2026.12.16 and Node 24.22.1. No Gateway, model or account connection is required.

## 3. Connect one reusable key when supported

The owner can reuse a key or create one under **API key** in a list or **Settings → Integrations**. Review the selected list names, permissions and expiry. All tools using the same key get the same access. MyLister decrypts selected task text for read-enabled tools. New lists remain private.

Keep the default staging API and set `LISTER_ENVIRONMENT=staging`. Choose **one** method.

- **Host secret** — The owner enters the key once in the private `LISTER_STAGING_API_KEY` setting of the service running Node. Leave `LISTER_SKILL_STORAGE` unset.
- **[Windows Credential Manager](../README.md#save-a-key-on-windows)** — Use a personal Windows profile. Both the host and setup terminal require `LISTER_ENVIRONMENT=staging`, `LISTER_SKILL_STORAGE=windows` and the same absolute private `LISTER_CONFIG_DIR` under Local AppData. Leave host keys and URL overrides unset. The owner runs `node dist/index.js connect skill` in a private terminal, pastes once at the hidden prompt and waits for save confirmation. Windows may sync credentials. Without Windows storage, the terminal prompt performs a one-time check only.

Keep credentials out of chat, commands, shell history, screenshots and reports. If private entry is unavailable, report setup as pending.

Restart the Skill and run `node dist/index.js show connection status` in a fresh task. Report the list count, permissions and expiry only if verified. **Stop here.** Skip pairing, passkey approval and account-wide enrollment. Never read or change tasks during installation or use a broader credential after denial. Earlier connection-only keys check status only. See [selected task commands](../README.md#work-with-selected-tasks-in-staging) for separate user requests.

After replacing a reusable task key in MyLister, run `node dist/index.js update skill` with the original Windows profile and folder. Paste the new key at the hidden prompt. For host storage, replace the host secret and restart. Check connection status before using the key. Check the list before repeating an unconfirmed addition.

The owner may remove a Windows copy with `node dist/index.js forget skill` and `FORGET`. Other clients keep access. Revocation in MyLister on any connected list or in **Settings → Integrations** stops every copy.

## Other modes by explicit request only

**Optional installation-bound Skill preview.** Use the private directory and staging pin below. For an owner who explicitly chooses [one paste on Windows](../README.md#save-a-key-on-windows), use a private directory under Local AppData and `LISTER_SKILL_STORAGE=windows` in the same personal Windows profile. Windows may sync saved credentials. Leave the host key setting empty in this mode and skip the environment-key check in step 4.

The owner runs `node dist/index.js pair skill` in a private local terminal on the intended host. They open its link and check the account and the first eight fingerprint characters in Settings → Integrations. If they match, enter the last eight characters from the terminal in Settings, approve once, and paste the issued key at the hidden prompt within ten minutes. Only host-managed installs need that credential in the staging secret setting as well. Keep the private directory unchanged. If an interactive terminal is unavailable, stop before pairing. Never pipe a key or put it in chat or command arguments. Restart the Skill, run `node dist/index.js show connection status` and stop. No list access is available in this preview.

**Existing account-wide access**

Have the user create a **new staging API key for this installation** in [MyLister staging](https://listerbeta.up.railway.app) → **Settings → API Keys**, with a recognizable name such as `Dot staging` or `OpenClaw staging`. Reuse that installation's existing key when updating it.

The user enters the key through a private secret-entry facility or configures their existing secret manager/service launcher to inject it into the Node process as **`LISTER_STAGING_API_KEY`**. Do not ask them to paste it into chat. Do not put the value in command arguments, shell history, Git, screenshots, task reports, or skill instructions. This guide does not assume Dot provides a particular API-key settings panel.

Configure these **non-secret** settings in the same launcher/runtime:

| Setting | Staging value |
| --- | --- |
| `LISTER_ENVIRONMENT` | `staging` |
| `LISTER_CONFIG_DIR` | Absolute, private, persistent directory specific to this installation |

Example private directories are `%LOCALAPPDATA%\MyListerSkill\dot-staging` or `%LOCALAPPDATA%\MyListerSkill\openclaw-staging` on Windows, and `~/.config/mylister-skill/dot-staging` or `~/.config/mylister-skill/openclaw-staging` on Linux/macOS. Expand these examples to absolute paths before configuring `LISTER_CONFIG_DIR`; the client does not expand a literal `~` in that variable. Restrict the directory to its owning OS user. In a container, use a private persistent volume that survives recreation.

### Getting the credential into the right process

- **Dot/local tasks:** configure the connected computer's task/command launcher or existing secret-manager integration. A variable entered in an unrelated terminal is not proof that an already running app or a delegated task inherits it. Refresh/relaunch the relevant runtime if needed, then check from the exact task that will run MyLister.
- **OpenClaw:** inject the real `LISTER_STAGING_API_KEY` through the execution service's approved secret delivery mechanism. This skill currently has **no `metadata.openclaw.primaryEnv`**, so setting only `skills.entries.lister.apiKey` does not configure it. Do not insert a SecretRef object or a vault-reference string into the environment variable and treat it as the resolved key. The client needs the actual key bytes locally for authentication and encryption-key derivation.
- OpenClaw can keep the **non-secret** pin in `skills.entries.lister.env`, for example `{ "LISTER_ENVIRONMENT": "staging" }`, and set `skills.entries.lister.enabled` to `true`. Merge these fields into the active configuration; retain unrelated settings. These host-run entries do not automatically inject values into a sandbox. Give the selected sandbox its own approved credential delivery and persistent config mount; do not disable sandboxing just to make setup pass. See [host versus sandbox environment](https://docs.openclaw.ai/tools/skills-config#sandboxed-skills-and-env-vars).

If no private credential-entry or delivery mechanism is available, finish installation and report that credential configuration is pending, naming the required variable and execution host. Do not request the value in a normal agent question. An operator can configure it privately and resume setup.

### OpenClaw private-Gateway alternative

For a private, single-owner Gateway using OpenClaw-managed **host exec**, the operator can run the following in their own private terminal and enter the key at its no-echo prompt:

```sh
openclaw secrets store set LISTER_STAGING_API_KEY --kind env
```

Use the active Gateway/profile's CLI context; check the installed version's `openclaw secrets store set --help` first. Do not append `--value` or run an agent-visible credential listing afterward. This deliberately creates an **agent-readable, Gateway/team-scoped environment entry**; it is appropriate only when that Gateway's agents are intended to have this account authority. Start a new agent run before checking setup. With OpenClaw's Codex harness, use `gateway_exec` for Gateway-hosted commands. This store route does not supply sandbox, remote-node, ACP, or Codex-native shell environments; use their own private credential delivery instead. See [OpenClaw's store CLI](https://docs.openclaw.ai/cli/secrets#set-values-safely).

Protected `secret` entries can supply opaque egress placeholders instead. As a consequence of [MyLister's local key derivation](https://github.com/mgoettel13/myLister-Skill/blob/main/src/identity.ts), an egress-only placeholder is insufficient for this client, even if an HTTPS proxy later substitutes a valid authentication header. See [stored-credential behavior](https://docs.openclaw.ai/tools/secrets#using-a-stored-credential). Do not disable the host's security controls to bypass this distinction. The Node process needs the actual credential; environment delivery keeps it out of chat, but does not make it unreadable to every command with the same execution authority.

## 4. Verify the account-wide staging configuration

For an existing host-managed account-wide installation only, run the following in the same execution environment.

```sh
node --input-type=module -e "import { initialConfiguration } from './dist/configuration.js'; const c = initialConfiguration(); console.log(JSON.stringify({environment:c.environment,baseUrl:c.baseUrl,keyConfigured:Boolean(c.apiKey)}));"
```

Expected output has `environment: "staging"`, `baseUrl: "https://lister-api-public-staging.up.railway.app"`, and `keyConfigured: true`. The command prints no credential. Check for unexpected origin overrides before continuing. Use that public API origin without `/api` or `/v1` appended; `https://listerbeta.up.railway.app` is the approval UI, not the API base.

If the key is absent, repair the secret delivery on the actual host/profile/container. Do not copy a production key into the staging variable. Keep `LISTER_ENVIRONMENT=staging` for this staging installation; it intentionally prevents accidental switches to production.

## 5. Enroll account-wide keys and obtain the owner's approval

Only when the owner requested this legacy mode, run the following from the installed Skill folder.

```sh
node dist/index.js switch to staging
node dist/index.js setup encryption
```

Setup creates an encrypted local installation identity and requests approval. Return the MyLister approval link and **public installation fingerprint** to the user. The user opens the link in their normal browser, signs in to the correct staging account, compares the fingerprint, and approves **Enable encrypted access / Approve with passkey** in **Settings → API Keys**. If asked to unlock the account first, they complete that step in Security settings and return to API Keys.

The user performs the passkey step themselves. Never request their passkey, recovery material, browser cookies, or account root. Approval delegates the account's existing and future content access with its current shared-list rights; there are no per-list integration permissions.

Do not create another API key, delete local identity files, or repeat enrollment from a different config directory while approval is pending. Retry with the same installation, key, origin, and configuration directory.

## 6. Confirm account-wide access from a fresh task

After approval, run the following checks.

```sh
node dist/index.js show connection status
node dist/index.js get my lists
```

Require status to report **staging**, the expected account, and **active encrypted access for this installation**, followed by a successful list read. Readable list content is private: report success/counts rather than copying titles into installation logs. An empty account may validly return no lists. Do not create/delete content or send email as an installation test.

Repeat the status check in a fresh task/session on the intended host to verify persistent credentials and identity storage. Confirm the host discovers the intended `lister/SKILL.md` path. A direct CLI success without host skill discovery is only a partial installation.

Report the host/profile, installed absolute path, source revision, selected environment/API origin, skill discovery result, and enrollment/read result. If waiting for private credential entry or passkey approval, state that exact remaining step; do not mark installation complete.

## Troubleshooting and maintenance

| Symptom | Agent action |
| --- | --- |
| Skill missing or wrong implementation selected | Inspect effective catalog, source precedence, allowlist and execution host; refresh/start a fresh task. Preserve other installations. |
| `dist/index.js` missing | Reinstall the approved archive from its parent installation folder, or run `npm ci` only in a complete source checkout. |
| Reusable preview unavailable | Report hosted support as pending. Never switch modes or environments to continue. |
| Key present in an operator terminal but missing in the task | Fix launcher/service/container injection; check with the redacted configuration command above. The client does not automatically load `.env` files. |
| Environment is pinned to production | Leave it unchanged. Use a separate staging profile pinned to `staging`. |
| Pending approval or installation mismatch | Use the same key and persistent config directory, and review the fingerprint in API Keys. |
| Invalid/expired/revoked key | Have the owner configure a valid staging key privately. Only legacy account-wide keys need a new enrollment. |
| Interrupted Windows save or removal | Close all Skill processes using this folder. If an empty `windows-skill.id.busy` file remains after a crash, remove only that empty file, keep `windows-skill.id`, and check connection status before retrying. |
| Lost/corrupt local identity | Preserve evidence; do not silently overwrite it. If unrecoverable, the owner revokes the old key and sets up a new key/installation. |
| Unsupported encrypted API or locked/stale content | Verify the staging origin and account readiness; report the error. Never use a plaintext fallback or weaken TLS. |

Keep source updates separate from credential changes. Preserve `LISTER_CONFIG_DIR` and its encrypted identity across updates and restarts. To remove access, revoke the installation's API key in MyLister. Removing only the skill folder does not revoke that key.
