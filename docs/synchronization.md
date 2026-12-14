# Rehearsal synchronization

## Clock mapping and scheduling

A four-timestamp exchange estimates a clock offset of `((t1 - t0) + (t2 - t3)) / 2` and a network RTT of `(t3 - t0) - (t2 - t1)`. The rehearsal client uses `performance.now()` and the server uses its monotonic clock. The client starts with five usable samples, favors low-delay samples, estimates clock drift over a longer window, and checks for stale estimates. The offset estimate can be biased by asymmetric network paths, even when RTT stays low.

A separate mapping samples the browser’s local monotonic and Web Audio rendering clocks. Every 25 ms the scheduler plans roughly 220 ms ahead. It schedules note onsets, note ends, and countdown clicks on the audio clock. A shared revision limits the previous note schedule at its effective timestamp, including notes still sounding at a pause, seek, tempo change, or song change. Count-in pulses retain their original anchors if the leader edits settings during the count.

The scheduler uses fresh estimates for future notes and gradually applies small corrections. When low-delay samples consistently show a phase change above 30 ms, it keeps the current mapping until it can realign at a measure boundary. If the transport is idle, it can adopt the new estimate immediately. A client entering a loop already in progress, or recovering from late scheduling, uses a measure boundary with sufficient lead. If the selected loop has no measure boundary, it enters at the loop start. A client recreates a sustained note that crosses the entry point.

## Diagnostics and verification

The rehearsal view displays recent RTT, estimated clock uncertainty and drift, late events, and boundary realignments. The leader can also see estimated clock uncertainty reported by participants. Where available, the browser reports audio processing and output latency separately. A usable output timestamp and an optional per-device correction can adjust local onsets. See [calibration and recovery](calibration.md). An external recording on one clock is still needed to verify the wired and Bluetooth outputs.

Run the deterministic tests with `node --test tests/*.test.mjs`. The ten-minute simulation in `tests/rehearsal-sync.test.mjs` uses three clients with different monotonic and audio clock rates, asymmetric delay, and occasional delay spikes. Each client scheduled all 1,200 expected clicks without duplicates in the verified run. The maximum difference between the earliest and latest simulated client was **9.15 ms**, with **8.03 ms** at the 95th percentile. The run is a logical scheduling result for the modeled conditions.
