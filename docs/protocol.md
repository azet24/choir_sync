# Rehearsal WebSocket protocol

Open `/ws/rehearsal` from the same HTTP origin as the player. Send JSON objects with a `type` field. The independent headphone timing experiment uses `/ws` and a separate organizer code. Session messages carry musical events and participant state. The browser generates audio locally.

## Membership and authorization

| Request | Fields and behavior |
| --- | --- |
| `create_session` | `name` and `song_id`. Creates an in-memory room with an eight-character random join code and assigns the creator as leader. |
| `join_session` | `name` and `code`. The server matches the code without regard to case. Display names have up to 40 printable characters. |
| `participant_ready` | Boolean `ready`. The browser makes the control available after audio activation and clock sampling. |
| `set_follow` | Boolean `following`. An independent singer stays listed in the room while controlling their local player. The current leader always follows the shared transport. |
| `transfer_leader` | The `participant_id` of another member of the same room. The server issues a new leader credential and invalidates the old one. |
| `claim_leader` | A connected member may take over only when the room has no leader. The first accepted claim becomes the new leader. |
| `leave_session` | Removes the current member. An empty room is discarded. |
| `resume_session` | `session_id`, `participant_id`, and `participant_token`. Restores a member while the credential is valid and binds the member to the replacement socket. |
| `heartbeat` | An application-level heartbeat that the server echoes, alongside the transport's WebSocket heartbeat. |

`session_joined` returns `session_id`, `participant_id`, a private `participant_token`, and `resumed`. Member commands carry the participant token and must arrive on the socket bound to that member. Leader commands also carry the current `leader_token`, delivered only to the leader in `leader_credentials`. `participants_update` contains a revision, possibly vacant `leader_id`, the leader's grace deadline if applicable, and members' names, connection status, readiness, and follow status. It contains no credentials.

On an explicit leader departure, the server stops the transport, cancels pending changes, and promotes the first connected member when one is available. If the leader unexpectedly disconnects, the server holds their place and keeps the existing timeline for up to 15 seconds from connection loss detection. Returning during that window preserves leadership and issues a new leader token. On expiry, the server stops the transport, clears pending changes, and leaves leadership vacant for a connected member to claim. Other disconnected members can restore their places for 30 seconds. Recovery clears readiness and restores the current playback snapshot and follow preference. Rebinding closes the older socket with application code `4001`. Active rooms and credentials expire when the process stops.

The server validates the socket origin and payloads, limits message size to 4 KiB, and uses a per-socket rate limit. Room and participant counts are bounded. The local HTTP connection is unencrypted.

## Shared transport

| Leader request | Fields beyond the credentials |
| --- | --- |
| `request_song_change` | `song_id` from the validated catalog. Stops and resets the range and tempo for the new song. |
| `request_play`, `request_resume`, `request_pause`, `request_stop`, `request_restart` | No additional fields. |
| `request_seek` | `position_beats` within the selected range. |
| `request_tempo_change` | `tempo_bpm` from 40 to 180. |
| `request_range_change` | `range_start_beat` and `range_end_beat` within the song, with a span of at least 0.125 beats. |
| `request_loop_change`, `request_metronome_change` | Boolean `loop` or `metronome`. |
| `request_countdown_change` | Integer `countdown_measures` from 0 to 2. |

A `playback_state` message sends the session ID, the latest transport revision, the effective state, and a queue of pending states. Each state includes the song ID and version, status (`stopped`, `paused`, or `playing`), tempo, position, range, loop, countdown, and metronome settings. `execute_at_server_ms` says when the revision becomes effective. `position_at_server_ms` anchors the musical position and may be later when there is a count-in. An active count-in also carries `count_in_start_server_ms` and `count_in_pulse_ms`. All timestamps and durations in these fields are in monotonic server milliseconds. Accepted changes are ordered, and clients ignore duplicate or older playback snapshots.

The browser sends `clock_sync` with its local monotonic `t0`. The server responds with `clock_sync_response` containing `t0`, `t1`, and `t2`. The browser records `t3` and estimates offset and drift from recent low-delay samples. Joined clients may send `clock_metrics` with `rtt_ms` and `uncertainty_ms` from 0 to 1,000. The server increases the lead when `350 ms + 2 × recent RTT` from a following member exceeds the configured minimum. The default minimum is 1,000 ms and can be set with `serve --lead-ms`. The client schedules revisions, count-in pulses, and outgoing note cutoffs against Web Audio timestamps. See [synchronization](synchronization.md) for the clock model, late entry, and diagnostics.

Failed requests produce an `error` message with a `code`, such as `unknown_session`, `unknown_song`, `invalid_value`, `not_joined`, or `leader_required`. Successful voluntary departures produce `session_left`.
