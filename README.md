# Company Workbench for Forge

Company is a Windows workbench plugin for Forge / DSH Desktop. It provides local task queues, role conversations, employee configuration, meetings, and a model-call ledger. The plugin starts a loopback Node.js service on port 3847 and embeds the workbench in Forge. The task graph and local storage are managed by this service.

## Install in Forge

1. Install Node.js 22.19 or later and make sure the installed version can run the dependencies in package-lock.json.
2. Clone or extract this repository to a directory named dsh-company inside your Forge plugin directory (on the default Windows profile layout, %USERPROFILE%\.forge\plugins).
3. Run npm ci from the dsh-company directory.
4. Add the following entry to your active Forge profile's cordis.patch.yml and restart Forge.

```yaml
- insert:
    - id: dsh-company
      name: dsh-company
      config:
        enabled: true
```

If Forge uses an embedded runtime that cannot launch Node as a command, add node under config with the absolute path to your local node.exe. Existing installations can also supply root for a separate checkout containing genesis/server.mjs. A fresh installation uses the server packaged with the plugin.

Open Company Workbench from the Forge sidebar. You can also run npm start from this repository and open http://127.0.0.1:3847/#organization in your browser.

## Configure models and storage

Add your own API endpoints and keys through Settings. Task planning and the default DSH route require a DeepSeek API profile. Local execution requires the chosen Harness to be installed separately. The default Windows data directory is under %LOCALAPPDATA%\GenesisAIStudio. Model credentials, SQLite databases, task files, and conversations belong in local storage.
