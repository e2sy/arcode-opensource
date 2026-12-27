# Checking renderer performance and startup

Run the regression suite from a source checkout with Node.js 24. It uses the
built-in test runner, synthetic messages and a small DOM fixture. It does not
launch Electron or require an account.

```sh
node --test scripts/renderer.test.mjs
```

The tests import the tree model directly. For bundled helpers, they read the
source between two known declarations. If a new bundle changes a name, check
the call site and update the matching test before changing the anchor.

## Desktop smoke test

1. Use a disposable workspace with nested folders, files marked as ignored
   and tracked files with changes. Expand a folder, change a file and check
   that the Git annotations update without moving the selection. Explicit
   Git states take priority over ignored annotations.
2. Open a conversation with a repeated term and a line containing `İ🙂Ab`.
   Search for `ab`. The highlight should cover the last two characters.
   Move forward and backward through repeated results. The active match
   should scroll into view and all other matches should stay highlighted.
3. Search for the same text in a file preview, then replace the preview
   content. The next jump should use the new text. Close search and check
   that the highlights disappear.
4. With several elapsed-time labels visible, hide and show the window.
   Labels should catch up when visible. Remove a terminal tab and confirm
   that remaining tabs keep their order and selection.

## Check a single startup

Pass a directory that contains `main.log` and, when available, `renderer.log`.

```sh
node scripts/renderer-startup.mjs "./example-log-directory"
```

Replace `./example-log-directory` with the directory for one launch. The script reads
at most the last 512 KiB of each file. It prints counters and flags without
log text, paths, message content or URLs. It does not start or stop processes.

- `partial` means earlier events may have been omitted.
- `fatalRendererError` is `null` when there is no renderer log.
- `service` is the last recorded service event. A value of `ready` can coexist
  with a fatal renderer error.
- `lastStartToReadySeconds` measures the most recent paired start and ready
  events at one-second resolution. A reused service may have no start event.
- `cacheError`, `gpuExits` and `exitedBeforeListening` describe the observed
  log segment. Coincident events do not establish a cause.
