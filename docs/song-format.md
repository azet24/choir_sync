# ChoirSync song JSON

Save one UTF-8 JSON object per `.json` file. Put user songs in a folder and pass `--songs-dir` when starting the player. The built-in [SATB exercise](../src/choir_sync/songs/first-light.json) is a complete example. A smaller two-part file could look like this.

```json
{
  "id": "example-duet",
  "title": "Duet in C",
  "version": "1",
  "key": "C major",
  "time_signature": { "numerator": 6, "denominator": 8 },
  "default_tempo_bpm": 84,
  "duration_beats": 3,
  "sections": [
    { "id": "opening", "name": "Opening", "start_beat": 0, "end_beat": 1.5 }
  ],
  "voices": [
    {
      "id": "upper", "name": "Upper part",
      "notes": [{ "pitch": 72, "start_beat": 0, "duration_beats": 1.5 }]
    },
    {
      "id": "lower", "name": "Lower part",
      "notes": [{ "pitch": 60, "start_beat": 0.5, "duration_beats": 2.5 }]
    }
  ]
}
```

## Beats and notes

Positions start at zero and use quarter-note beats, including fractional values. At 120 BPM one beat lasts half a second. A 6/8 measure is three quarter-note beats long. The metronome pulses on each eighth note, with a higher click at the start of the measure. A partial last measure ends at `duration_beats`.

`pitch` is an integer MIDI note number from 0 to 127. `start_beat` and `duration_beats` describe the sounding interval. Leave rests as gaps. Overlap events for chords or simultaneous lines in the same part. Encode tied notes across beats or measures as one longer event. A seek into a sustained note starts the remaining portion in the player. A range boundary stops the note at the end of the range.

## Validation

- `id`, `title`, `version`, `time_signature`, `default_tempo_bpm`, `duration_beats`, and `voices` are required. `author`, `key`, `sections`, and `draft` are optional. Set `draft` to `true` for unverified transcriptions.
- Song, section, and voice IDs start with a lowercase ASCII letter and use up to 64 lowercase letters, digits, hyphens, or underscores. Song IDs are unique in the catalog. Section and voice IDs are unique within their own list. Increment `version` when changing musical content and keep the song ID to retain the browser’s saved mix.
- A signature uses integer values from 1 to 32. The denominator must be a power of two. Tempo is 40–180 BPM and duration is from 0.125 to 10,000 beats.
- Sections and custom playback ranges span at least 0.125 beats. A note lasts at least 0.01 beats and must fit within the song duration. Preserve unresolved notes as gaps in a draft score.
- A file may be up to 2 MB. A song can contain 1–24 voices, up to 256 named sections, and up to 12,000 notes across the voices. Voice lists can contain no notes for a silent part. Notes are sorted by start position when loaded.

The catalog skips invalid files and duplicate IDs and shows the reason in the server terminal. Packaged songs take precedence over user files with the same ID. Restart the server to reload edited files.
