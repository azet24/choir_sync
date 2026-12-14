# Milestone 0a headphone timing test

## Set up

Start `python -m choir_sync` and open `/timing-test` on the advertised LAN URL in Android Chrome and iOS Safari. The dedicated `python -m choir_sync timing-test` starts the same experiment at `/` without the player. For address selection, bind options, and connectivity troubleshooting, see the [LAN server guide](lan-server.md).

Use a private rehearsal network. Ordinary LAN HTTP does not encrypt the temporary organizer code or other traffic. Stop the experiment with Ctrl+C after testing.

Connect wired headphones to one phone and Bluetooth headphones to the other. Keep both tabs visible. Set a low listening volume and tap **Włącz dźwięk** on each phone. **Gotowe do próby** means the device has a running audio context and enough clock samples. The organizer can start a run from a separate browser without enabling audio there. Open **Uruchom próbę jako organizator**, enter the console code, and choose a count from 5 to 600. Every fifth click has a higher pitch, starting with the first click.

## Measure and calibrate

1. Label the channels and place one close microphone at each earpiece. Record both channels together on a recorder or audio interface with a single clock. Verify channel skew with a common reference click and check for bleed. Use 20 clicks to check levels and confirm the two headphone outputs are distinguishable in the recording.
2. Set both browser corrections to zero. Record a short baseline with the wired route as the timing reference. Use the median signed onset difference to suggest the Bluetooth correction. If Bluetooth consistently arrives 120 ms after wired, enter `120` ms on that device. A negative value delays output. Corrections are stored locally where possible, and a run on an already connected phone uses the value selected when the run arrives. Keep the headphone routes and corrections fixed during verification.
3. Make an independent 600-click recording after calibration. Compare onset times on the shared recording clock and record the 95th percentile and maximum of absolute skew, drift between the beginning and end, and missing or duplicate clicks. Note each phone’s displayed RTT, whether it used an output estimate or the Web Audio clock, and the number of clicks scheduled or skipped locally. A scheduled click count reflects browser activity and does not establish that the headphone produced the click.
4. Repeat a shorter run after swapping the wired and Bluetooth routes where practical. Check repeatability after reconnecting Bluetooth or restarting the browser. Check separately that reopening the page during a run plays future clicks instead of replaying past ones. Exact seeking and shared pause/resume are later milestones. Record interruptions separately so they do not obscure the steady-playback result.

## Record results

| Trial | Phones, browser versions, headphone and adapter models | Offset per output | RTT and clock source | Acoustic p95 / max | Missing / duplicate | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Short baseline | | | | | | |
| Fixed calibration, 600 clicks | | | | | | |
| Swapped routes or repeat after reconnection | | | | | | |

Compare the mixed setup with the provisional targets of 95% of clicks within 20 ms, every click within 40 ms, and zero missed or duplicate clicks. Review measured results before making these release requirements or changing the initial 1,500 ms scheduling lead and ±300 ms calibration range. Measurements from this two-phone experiment cover only the tested combinations.
