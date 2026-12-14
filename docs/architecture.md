# ChoirSync architecture

## Foundation

The installable `choir-sync` distribution uses setuptools and a `src` layout. Both `python -m choir_sync` and the installed `choir-sync` command call the same CLI. pytest and Ruff are development extras. Add runtime dependencies when implementation starts using them.

## Server and playback state

`server.py` serves the player, join page, and timing experiment from one aiohttp application. `network.py` enumerates active interface addresses and chooses the QR address from the configured bind address and optional override. `player_server.py` adds the validated song catalog for independent practice. `song_library.py` loads packaged scores and optional JSON files from a directory supplied at startup. Routes serve song IDs already present in the catalog.

`sessions.py` authenticates rehearsal socket requests and owns in-memory membership and leadership. A disconnected member holds a short lease. `resume_session` rebinds the participant credential to the replacement socket, and lease expiry handles a missing leader. `session_playback.py` projects the playhead and validates commands against the effective or latest queued state. Transport changes receive revision numbers and future timestamps on a monotonic server clock. The browser processes future revisions before they take effect and keeps the mixer outside that contract.

## Clock estimates and browser audio

For standalone practice, `player-timeline.mjs` converts a score and selected range to audio-time events, clips sustained notes at the entry point and range boundaries, and repeats a loop from the same clock anchor. `player-audio.mjs` uses Web Audio timestamps for its look-ahead window and maintains independent gain nodes for each vocal part. Browser-only preferences are separate from transport and score data. The timeline and mixer rules are tested independently of audio hardware.

`rehearsal-clock.mjs` estimates clock offset and drift and maps server time onto the Web Audio clock. `rehearsal-scheduler.mjs` walks the authoritative revision queue, builds score windows shared with the standalone engine, and trims outgoing notes at each cutover. It clips temporary playback after disconnection and can reschedule a client at a safe musical boundary. `calibration.mjs` holds the local headphone profiles and validates timestamps used for output-aware scheduling. The UI updates on effective revisions independently of the scheduler.

## First timing experiment

`timing_test.py` serves an isolated experiment with one finite click run at a time. A temporary organizer code protects the start command. All listeners receive a single future server timestamp, a count, and a one-second interval. The browser refreshes clock estimates from recent low-RTT samples and schedules local clicks about 220 ms ahead. It uses an estimated output timestamp when available and falls back to the Web Audio clock. Corrections are local to the browser and are read when it receives a run.

A separate shared-clock recording measures the sound from wired and Bluetooth earpieces. The [timing test procedure](timing-test.md) explains how to collect evidence and review the provisional targets.
