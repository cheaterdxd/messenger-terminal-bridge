# Messenger Terminal Bridge

A local Chrome extension plus a Bun terminal client. The extension reads the visible Messenger conversation DOM and forwards text to the terminal through Chrome Native Messaging. Replies are confirmed in the terminal before the extension fills and submits Messenger's composer.

## Requirements

- Linux, Google Chrome, Bun 1.4.4+
- A Messenger tab open at `https://www.facebook.com/messages/...` or `https://www.messenger.com/...`
- The terminal client running while the extension is connected

The extension does not call Facebook's private network APIs or export cookies. It only observes DOM content on the Messenger routes declared in its manifest. This is a DOM adapter, not a supported Messenger API; Facebook can change markup at any time. Conversation history is limited to messages currently rendered in the page, and only conversations present in the loaded sidebar can be selected.

## Install

1. In Chrome, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this repository's `extension/` directory.
2. Copy the extension ID shown by Chrome.
3. From this repository, register the native host for that exact extension:

   ```sh
   bun run install-host -- <chrome-extension-id>
   ```

4. Start the terminal client:

   ```sh
   bun run start
   ```

5. Keep a Messenger tab open on the Messages view. Reload that tab after installing/reloading the extension. The page remains in the background; the terminal does not open the Facebook feed.

The installer writes the native host manifest under `~/.config/google-chrome/NativeMessagingHosts/` and private local config under `~/.local/share/fbterm/`. The native host launcher uses the current Bun executable and this checkout's absolute path, so keep the project in place after setup.

## Use

Terminal commands:

- `list` — show conversations currently found in Messenger's loaded sidebar
- `open <conversation-id>` — select a conversation in the background Messenger tab
- `send <text>` — ask for confirmation, then fill and submit the composer
- `refresh` — rescan the current page
- `help`, `quit`

IDs are printed by `list`. New messages are printed as the DOM observer finds them. A successful send result means the matching outgoing text appeared in the conversation DOM; it does **not** confirm server delivery or read status. If the result is unknown, inspect the conversation before retrying to avoid sending duplicates.

## Troubleshooting

- If the terminal reports no browser connection, start it first, then reload the Messenger tab. Native host failures appear in `chrome://extensions` → the extension's **service worker** / **Errors** view.
- If `list` is empty, make sure the extension is enabled and the browser is on a Messages route. The reader only recognizes conversation links whose URLs contain `/messages/t/<id>`.
- If messages are missing, Facebook may have changed its DOM or not rendered older messages. The current adapter uses message IDs/test IDs, rows, and a bounded `dir="auto"` fallback; it has not been verified against a live account.
- If sending fails, do not retry until checking Messenger. Button labels, composer structure, and event behavior vary by Facebook rollout and locale.
- If the socket path is reported as already in use, verify no other client is running. For a stale socket after a crash, remove `~/.local/share/fbterm/bridge.sock` and restart.

## Uninstall

1. Remove the extension from `chrome://extensions`.
2. Remove `~/.config/google-chrome/NativeMessagingHosts/com.local.fbterm.json`.
3. Remove `~/.local/share/fbterm/` if you no longer need its local config or launcher.

## Development checks

```sh
bun test
```
