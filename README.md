# MyLister skill

One generic API client and skill for Dot, OpenClaw, Codex, and other hosts supporting SKILL.md. It manages MyLister content and encrypts/decrypts on the computer running the skill.

## Install

**Agents installing for Dot or OpenClaw:** follow the [agent installation guide](references/agent-installation.md) to find the actual skills directory, configure credentials privately, and complete staging enrollment. Users can give their agent this request:

> Install the generic MyLister skill from https://github.com/mgoettel13/myLister-Skill for staging. Follow references/agent-installation.md. Find this host's actual skills directory, build the complete client, configure the staging key through private secret entry, and verify discovery and encrypted access. Give me the approval link and fingerprint when my passkey approval is needed. Do not ask me to paste the key into chat.

Requires Node.js 22.13 or later.

```sh
git clone https://github.com/mgoettel13/myLister-Skill.git
cd myLister-Skill
npm ci
```

The prepare script builds the client. Install this complete folder in your host's configured skills directory. Copying SKILL.md alone does not install the executable. For OpenClaw, use the skills directory configured for that instance. Dot uses local skills through its connected computer, which must be online with the ChatGPT app running. See [official Dot documentation](https://learn.chatgpt.com/docs/dots).

## Pair this Skill in staging

When Skill pairing is enabled, start from the computer that will run the Skill. Pin `LISTER_ENVIRONMENT` to `staging` and use a private, persistent `LISTER_CONFIG_DIR` for this installation. Keep the default staging API.

**One paste on a personal Windows profile.** The preview can save the verified Skill key in Windows Credential Manager. Windows may sync credentials with a managed profile. Applications running as you may also be able to use saved credentials. Avoid this option on shared computers. The encrypted signing identity must stay in the same private folder. Use a separate folder for each installation.

Set these three non-secret values in the host and the terminal running setup. For example, in PowerShell use

```powershell
$env:LISTER_ENVIRONMENT = 'staging'
$env:LISTER_SKILL_STORAGE = 'windows'
$env:LISTER_CONFIG_DIR = Join-Path $env:LOCALAPPDATA 'MyListerSkill\personal-staging'
```

Use an absolute local path under your Windows Local AppData directory. Keep the optional native dependency installed. Use a clean host profile without API key or URL overrides. If a separate key already works, leave that profile alone. Hosts that provide their own secret storage can omit `LISTER_SKILL_STORAGE` and continue with the host-managed option below.

1. In a private interactive terminal, run `node dist/index.js pair skill`. Keep the terminal open.
2. Open the link it displays in your browser. The link carries only the public signing key. Choose the lists, permissions and expiry. Check the account and compare the first eight fingerprint characters in Settings → Integrations with the terminal. If they differ, cancel. Enter the last eight characters from the terminal in Settings and approve once.
3. Paste the issued Skill key at the hidden terminal prompt within ten minutes. Keep it out of chat and command arguments. The Skill verifies the approved fingerprint with the staging API before saving its encrypted signing key.
4. With Windows storage, wait for the save confirmation. The key needs no second entry. With host-managed storage, configure the same key through the host's private `LISTER_STAGING_API_KEY` setting. Restart the Skill and ask “Am I connected?” A successful check confirms the installation. Lists remain locked in this preview.

**Disconnect.** Revoke access in MyLister under **Settings → Integrations**. To remove the saved Windows key, run `node dist/index.js forget skill` from the original profile with the original settings. Check the displayed installation identifier and type `FORGET`. This removes the Windows credential and local pointer. It leaves the encrypted signing file in place. Local removal alone cannot revoke server access. If the computer is lost or setup fails after approval, revoke from MyLister first.

The [RFC 9449](https://www.rfc-editor.org/rfc/rfc9449.html) proof uses a dedicated ES256 signing key. The Skill saves the encrypted signing key under `signing-identities`. Protect both the host secret and private directory. Someone who copies both can act as this installation. A copied API key alone cannot recreate it. If setup is interrupted after issuance, the installation is lost, or you need to replace a key, revoke the connection and pair again.

## Staging preview for ordinary app keys

When enabled, **Settings → Integrations** issues a key for selected lists. Save it once in the host's private `LISTER_STAGING_API_KEY` setting and pin `LISTER_ENVIRONMENT` to `staging`. Run `node dist/index.js show connection status` or ask “Am I connected?” The Skill verifies the key at the default staging API and reports the list count, selected permissions and expiry. It never prints list IDs or the key.

This preview checks the connection only. Encrypted content stays locked until a secure way to approve the installation is available. Skip the enrollment steps below for these keys. To rotate a key, replace the host secret, restart the Skill and check the connection again.

## Staging setup for existing account-wide access

1. Create a separate API key for this installation in MyLister Settings > API Keys.
2. Set LISTER_STAGING_API_KEY through the host's secret/environment settings. Keep keys out of chat, command arguments, and this repository.
3. Run:

```sh
node dist/index.js switch to staging
node dist/index.js setup encryption
```

4. Open the returned MyLister approval link, compare the installation fingerprint, and approve encrypted access with your passkey.
5. Check:

```sh
node dist/index.js show connection status
node dist/index.js get my lists
```

Encrypted setup requires the matching MyLister API release. Staging API: https://lister-api-public-staging.up.railway.app. Staging app: https://listerbeta.up.railway.app.

The installation inherits all account content access, including future content. Existing shared-list read/edit permissions remain enforced. Give Dot and OpenClaw separate API keys so either can be revoked independently.

## Encryption and storage

Setup generates a P-256 key pair. The private key is encrypted locally with an API-key-derived key and bound to the API origin. MyLister receives the public key and, after approval, stores an account-key envelope encrypted for this installation. The client opens it locally and uses the browser-compatible list-key/content formats.

New lists include an owner account-key envelope, making them readable by the app and other authorized installations. Keys are used in memory. The agent receives the readable content needed for the request; keys never need to enter the conversation.

This reuses MyLister's existing account root and recovery model, including its server-assisted recovery. It does not replace account recovery or make a new claim that the server can never recover the root.

Private configuration defaults to %LOCALAPPDATA%\MyListerSkill on Windows, or ${XDG_CONFIG_HOME:-~/.config}/mylister-skill on Linux/macOS. LISTER_CONFIG_DIR can override it. Revoking the API key blocks future API access. A key alone on another host is not a replacement for the enrolled local identity; run setup with a separate key.

## Configuration

| Variable | Purpose |
| --- | --- |
| LISTER_STAGING_API_KEY | Staging credential |
| LISTER_PRODUCTION_API_KEY | Separate production credential |
| LISTER_ENVIRONMENT | Optional explicit host pin: staging, production, custom |
| LISTER_STAGING_BASE_URL | Trusted staging origin override |
| LISTER_PRODUCTION_BASE_URL | Trusted production origin override |
| LISTER_BASE_URL | Trusted custom origin or legacy default |
| LISTER_API_KEY | Legacy key bound to LISTER_BASE_URL, or production |
| LISTER_CONFIG_DIR | Settings and encrypted identity location |
| LISTER_CONTACTS | Optional JSON name-to-email aliases |

Selected environments persist across separate CLI calls. An explicit LISTER_ENVIRONMENT pins the host and overrides saved selection. Production defaults to https://api.mylister.dev. Staging never inherits a production key. Custom origins must be configured explicitly. Requests require HTTPS and do not follow redirects.

## Use

```sh
node dist/index.js add "Call Mama" to my Today list
node dist/index.js create notebook list Journal
node dist/index.js create project list Launch
node dist/index.js get priority items
node dist/index.js search for meeting
node dist/index.js mark item 0123456789abcdef01234567 done
node dist/index.js email my Shopping list to Sarah
```

Send and email are aliases. "To me" uses the current account. Named recipients use actual contact information or configured aliases; ambiguous names are not guessed. Sending a copy is separate from granting shared-list membership. A successful email response means API acceptance, not confirmed delivery.

```ts
import { handleCommand } from './dist/index.js';
const result = await handleCommand('get priority items');
```

Agent hosts can translate natural requests into the parser's syntax. Commands also cover list/item edits and deletion, notes/comments, reminders, ordering, sharing, exports, attachments, and media. Permission and security failures never trigger a plaintext fallback.

Current encrypted-client limits: changing an existing list's type, generating legacy file URLs, voice transcription, and voice duration metadata are not supported. Create notebooks/projects with the desired type. Encrypted sharing requires the recipient to accept the key transfer in MyLister. Older media without stable encryption bindings cannot be moved safely. Reads beyond the raw API's pagination ceiling stop with an explicit error rather than returning a partial list. HTML exports use a basic escaped layout rather than the app's full themed presentation.

## Development

```sh
npm ci
npm test
npm pack --dry-run
```

Tests use synthetic keys, isolated temporary directories, and mocked HTTP. Do not target a real user's account. This skill is independent of the MyLister OAuth/Codex plugin.
