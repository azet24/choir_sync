# Headphone calibration and connection recovery

## Use or skip a headphone correction

1. Connect the headphones and enable audio. Open **Kalibracja słuchawek** in the player.
2. Select a saved setup, or enter a name that identifies the headphones and adapter. Enter the residual correction from **−300 to +300 ms** in 5 ms increments. Positive values schedule sound earlier. Select **Użyj tych słuchawek i zapisz** to confirm the setup. Profiles are kept in this browser and stay local to the device.
3. If you have not measured the setup, select **Pomiń** or leave the calibration section closed. You can still follow playback and report readiness. ChoirSync shows headphone timing as unverified whether or not you have applied a correction.

The browser can use a recent Web Audio output timestamp to map its estimated output clock to local monotonic time. When the timestamp is unavailable or unusable, ChoirSync uses the Web Audio rendering clock. The manual correction is added to the active mapping, so enter only the remaining measured difference. The `baseLatency` and `outputLatency` values shown in diagnostics are estimates and are not added a second time. During playback, an output timing or manual correction change is applied at a safe measure boundary. [Web Audio specification](https://www.w3.org/TR/webaudio/)

For synchronized calibration clicks, open the test from the calibration section. Choose a saved correction in the test page or enter it manually. Ask the organizer to start the same timed run for both phones, then compare the real earpiece sounds on an external shared-clock recording. Follow the [click-test procedure](timing-test.md) to start with zero manual correction, estimate the residual, and verify in a separate run. ChoirSync does not record any audio.

## Recover during a rehearsal

- **Connection lost.** The app retains the rehearsal code and private participant credential in the same browser tab and retries with backoff. While reconnecting, it may continue the last known playback for up to five seconds after it notices the loss. It then stops local playback. A restored singer re-samples the clock, receives the latest authoritative state, and re-enters a playing loop at the next eligible measure.
- **Leader lost.** Other members see the leader recovery window. The existing session remains active for up to 15 seconds from server-side loss detection. If the leader misses that window, the server stops playback and clears pending commands. A connected singer may then choose **Przejmij prowadzenie**. Unexpectedly disconnected singers have 30 seconds to restore their membership. If a place has expired, join again with the room code.
- **Audio interrupted.** Return to the visible rehearsal tab and select **Przywróć dźwięk** if offered. The app drops queued audio while the tab is hidden or the audio context is interrupted. When the browser reports a headphone change or audio interruption, confirm the applicable profile again or skip the correction. App and OS behavior while the phone is locked varies. Leave the rehearsal tab visible. Where supported, the app requests a screen wake lock during the rehearsal. On ordinary LAN HTTP the browser may not expose that feature. [Screen Wake Lock API](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API)
