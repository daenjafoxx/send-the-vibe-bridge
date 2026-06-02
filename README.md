# Send The Vibe — VirtualDJ Bridge

Sits in your system tray and automatically mirrors every guest song request from Send The Vibe into your VirtualDJ "Ask The DJ" folder — in real time.

## Setup

1. Make sure you have a VDJ username set in your Send The Vibe settings (Customise → Virtual DJ Integration)
2. Install the app (run the `.exe` installer)
3. Click the tray icon (bottom right of taskbar)
4. Log in with your Send The Vibe email and password
5. That's it — leave it running while you DJ

## How it works

- Polls your Send The Vibe queue every 10 seconds
- Posts each new request to your local VirtualDJ Ask The DJ endpoint
- Because it runs on the same machine as VirtualDJ, geolocation matches perfectly
- Runs silently in the background — no window unless you click the tray icon

## Development

```bash
npm install
npm start
```

## Build installer

```bash
npm install electron-builder --save-dev
npm run build
```

Output: `dist/Send The Vibe Bridge Setup.exe`
