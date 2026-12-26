# Security Policy

[中文](SECURITY.md) | **English**

## Supported versions

The project is in early development (`0.x`). Security fixes are provided for the latest release only.

## Reporting a vulnerability

**Please do not report security issues through public issues.**

Use GitHub's private vulnerability reporting:
<https://github.com/luoqingciya/Qingci-Craft-Launcher/security/advisories/new>

Please include: affected version, reproduction steps, impact assessment and, if possible, a suggested fix.

We will acknowledge within 7 days and provide a remediation plan within 30 days of confirmation.

## Security boundaries

The launcher ultimately handles third-party credentials and executable downloads. Below is what is
**implemented today**, followed by what is **not yet implemented** — treat the latter as current
risk, not as an empty promise on a wishlist.

### Implemented

1. The launcher checks the **integrity** of the client JAR, libraries, natives and asset
   objects against SHA-1 digests in the version metadata and asset index. It caches the original
   vanilla JSON after verifying its manifest digest, preserving the mappings needed by loaders.
2. **Path traversal protection**: extracting assets and natives rejects `..`, leading `/`, drive
   letters and backslashes, so nothing is written outside the game directory. Directory names derived
   from an instance name keep only letters, digits and `-` `_`, so a `../` in the name cannot escape
   `instances/` either.
3. The launcher verifies **Fabric** dependencies using digests from the profile or Maven. For the
   Forge and NeoForge installer JAR, the launcher checks only the archive structure and installation
   profile. **These checks cannot establish the publisher's identity.** The launcher checks cached
   and downloaded prerequisites against SHA-1 digests when `install_profile` supplies them. Some
   processor dependencies lack digests, and locally generated outputs can also go unchecked.
   Installation runs Java code supplied by upstream projects.
4. **Mod download verification**: mods from Modrinth must carry a valid SHA-1 before anything is
   downloaded; remote file names are rejected if they contain path separators or `..`, so nothing is
   written outside `mods/`. **Dependencies installed automatically go through the same path** — being
   a convenience is not a reason to skip verification.
5. **Signed update packages**: the updater only reads
   `https://github.com/luoqingciya/Qingci-Craft-Launcher/releases/latest/download/latest.json`
   (the COS channel was shut down on 2026-11-10), and verifies the downloaded package against a
   **public key compiled into the binary** (minisign). A signature mismatch aborts the install. The
   version announced in the manifest must also match the version recorded inside the signature —
   otherwise a validly signed but older build could be paired with a forged version number to force a
   downgrade.
6. **Tokens only go to the OS keychain**: the auth layer (`qcl-auth`) never prints tokens. The only
   secret persisted is the **Microsoft refresh token** (a Minecraft access token lives under an hour,
   so storing it is pointless); it goes into the OS keychain (Windows Credential Manager / macOS
   Keychain / Linux Secret Service) and **never into a config file**, which is plaintext. When no
   keychain is available the launcher degrades to no persistence — login still works, it just has to
   be repeated next launch.

### Trust boundary of the download source

Automatic mode starts with the original source and may fall back to
[BMCLAPI](https://bmclapidoc.bangbang93.com/), a third-party mirror. Prefer BMCLAPI reverses the
order. Either mode can obtain both a manifest and its files from the mirror. SHA-1 verifies that
the file matches the manifest. When a single service supplies both, you still need to trust it.

Official only disables automatic fallback to BMCLAPI and skips download URLs in manifests
that point directly to `bmclapi2.bangbang93.com`. Redirects and separate installers may
still point to other hosts. Clicking **Test download sources**
explicitly requests the public version manifest from both services. The progress panel reports
successful entry points. The CDN that delivered the content may differ.

### Removing instance directories

**Remove only** leaves files on disk. Folder deletion requires a direct child of a managed
`instances/` directory with a `.qcl-instance` file and no overlap with the default, fallback
or other instance directories. Older instances without this marker can only be removed from
the list. The backend rechecks the directory and saves the configuration before deleting files.

### Token for the name database

Mod Chinese names are not shipped with the installer; they are fetched from a private artifact
registry at startup (see section 10 of [CONTRIBUTING.en.md](CONTRIBUTING.en.md)). That leads to an
uncomfortable fact: **the download token ships with the client**, and anyone can extract it from the
binary.

- Its scope is **only** download access to the `qcl-mod` folder, so the worst case is that someone
  downloads three public translation files. Do not widen that scope, and do not use it to reach
  anything else in the registry.
- The token appears on exactly one request — the file download. It is **not** set as a default
  header: the same client also talks to Mojang and Modrinth, and the token must not show up there
  or in any log.
- Downloaded data is checked against the SHA-256 the registry publishes. Note this is the same
  situation as BMCLAPI below: **the digest also comes from the same server**, so it proves the
  transfer was not corrupted, not that the content came from us. The real trust anchor is the
  registry itself.

### Not yet implemented (current risk)

1. **No protection beyond the OS keychain.** The refresh token is protected by the operating system;
   any process in the same user session that could read it could do plenty of other things anyway.
   There is no extra application-level encryption, because the key would have to live on the same
   machine — that only moves the problem.
2. **No code signing for executables.** Windows artifacts carry no Authenticode signature; macOS
   artifacts are not codesigned or notarized — **the macOS build ships in exactly that state**, so the
   first launch requires bypassing Gatekeeper manually (the README lists three ways). The "cannot
   verify the developer" prompt is a genuine warning, not a false positive.

> Keep the two kinds of signing apart: **minisign signatures on update packages** exist today and
> guarantee that an update really came from this project. **Code signing of the executables**
> (Authenticode / codesign) does not exist yet; it mainly affects OS trust prompts, not the integrity
> of the update channel.

### Trust boundary of the update mechanism

Updating is, in essence, "fetch an executable from the network and run it", so it has exactly one
root of trust: **the public key compiled into the program**. Two consequences worth knowing:

- If the private key leaks, its holder can sign arbitrary updates for every released client. The key
  lives only on the maintainer's machine and in an encrypted GitHub Actions secret; it is never
  committed.
- The manifest (`latest.json`) is not itself signed and travels over HTTPS. The only parts an attacker
  could tamper with are the version number and the release notes, because the package must still pass
  signature verification. A forged version number is stopped by the consistency check described
  above.

### Trust boundary of the login flow

Sign-in uses the OAuth 2.0 **device authorization grant** (RFC 8628), not the authorization code
flow: the user opens a Microsoft page in their own browser and types a short code, so the launcher
never sees the password.

**Why there is no PKCE and no `state`** — both belong to the authorization code flow and do not exist
in the device flow:

| Parameter | Problem it solves | Why the device flow does not need it |
| --- | --- | --- |
| PKCE (`code_challenge` / `code_verifier`) | authorization code intercepted during the redirect | there is no redirect and no authorization code |
| `state` | CSRF: proving the request came from us by echoing the value back on redirect | there is no redirect to echo it on |

So "no PKCE/state" is not an omission — neither is defined by RFC 8628.

**The client ID is not a secret.** Public clients have no client secret, and the ID appears in
plaintext in every request. Injecting it at compile time (`QCL_MS_CLIENT_ID`) only keeps the
maintainer's app registration out of the repository; **it is always extractable from the binary**
(`grep -a` finds it in a second). Actually preventing others from reusing it has to happen on the
Azure side, not in code.

**The risk this flow does have is device code phishing**: an attacker starts a device flow with their
own app and tricks a victim into entering the code, which authorises the victim's account to the
attacker's app. That happens outside the launcher and no client can prevent it; the only thing a user
can check is the app name shown on Microsoft's page. The UI therefore must:

- show the URL the user should visit and **never fold the code into a link**
  (`verification_uri_complete` would destroy the user's ability to tell who they are talking to)
- validate the URL with `qcl_auth::is_trusted_verification_uri` before opening it (https only, host
  must be a Microsoft domain) rather than trusting the address in the response
- respect the code's lifetime and stop polling when it expires

**No tokens are persisted today** (a deliberate constraint of `qcl-auth`). Persistence will use the OS
keychain (Windows Credential Manager / macOS Keychain / Secret Service), never a config file.

### What this project will not do

- Provide any way to bypass authentication
- Collect telemetry, or send account-related data anywhere other than official endpoints
- Commit private keys, certificates or tokens to the repository
