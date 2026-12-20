# Incident Desk

Offline incident tracking with React Native, JavaScript, SQLite and a Node.js REST API.
The client stores an incident and its pending operation in the same SQLite row.
Tap **Sync now** to send queued changes and refresh the local copy.

- A queued edit survives application reload. Unsent edits can be consolidated before the first send.
- A retry reuses the original operation ID and payload. The server persists the result and incident update in one SQLite transaction.
- A stale record version returns HTTP 409. The app displays both versions and lets the operator keep the local edit or accept the server version.
- The REST service listens on loopback. This demo has no authentication, remote hosting or cloud infrastructure.

## Run locally

Use Node.js 24 and npm. In two terminals from this folder:

```sh
npm ci
npm run api
npm start -- --web
```

Android export uses `npm run build:android`. To try on an Android device with a
compatible Expo client and ADB, forward the API port with
`adb reverse tcp:18765 tcp:18765` and start Expo. The benchmark did not execute
on an Android device.

## Sync and conflict walkthrough

1. Run the API and web client. Stop the API, add an incident, and reload the
   page. The row should still be marked pending.
2. Restart the API and select **Sync now**. The pending edit should become
   visible as a synchronized record.
3. Open a private browser window, synchronize the same incident, and edit
   it in both windows. Sync the first client's edit, then sync the second.
   Review the local and server versions shown for the second client.
4. Select **Use server** to accept the current server value. Select **Keep mine**
   to enqueue your edit with a new operation ID and the server revision.
   Sync again to apply the queued change if the revision still matches.

| Route | Purpose |
| --- | --- |
| `GET /incidents` | Return the current server records for the client pull |
| `POST /operations` | Apply an operation with `opId`, `id`, `base`, `title` and `status` |

An initial create returns 201. An update returns 200. Both preserve the operation
result for an identical retry. Reusing an operation ID with a different payload
returns 422. An outdated base revision returns 409 and includes the server copy.
The API acknowledgment and the local queue update are separate writes. A lost
response can therefore be retried without committing a second server change.

The app synchronizes on demand. It saves edits locally when the API is offline.
After a send attempt, finish synchronization or resolve the conflict before
editing that same pending operation again. The prototype uses a full read on
sync rather than an incremental feed.

## Verification

| Scenario | Result |
| --- | --- |
| Three local integration runs with separate on-disk SQLite client and server databases | 200/200 queued changes synchronized per run, 3.64 s median for the import after reopening |
| Concurrent delivery of the same HTTP operation | 100 requests, 99 replays, one committed record at version 1 |
| Concurrent edits | Both conflict resolution choices passed in each integration run |
| Lost HTTP response after commit | Retry returned the recorded result without increasing the record version |
| Expo web on Edge | Queued change survived reload while the API was blocked. A second browser context edited the same record and the user resolved the conflict. |
| Expo Android | Bundle exported successfully. |

Run `npm test` for integration checks or `node measure.mjs` for three
repeated measurements. The clock starts after reopening the client database
and includes sequential HTTP requests, the final pull and SQLite writes.
See [raw timing results](local-results.json).

For the browser check, export with `npm run build:web` and run
`python browser_check.py` with Playwright for Python and Edge installed.
It starts and stops its own local API and asset server. Keep ports 18765 and
18766 free. The web runner serves the isolation headers required by SQLite WASM.
