# ChoirSync repository instructions

- Check the current milestone in `docs/implementation-plan.md` before changing application behavior. Update the plan and the relevant documentation after verifying each milestone.
- Use Python 3.11 or newer, type hints for public Python interfaces, and English for source code and technical documentation. Keep user-facing text ready for translation, with Polish as the default interface language.
- Keep session authorization, clock calculations, song validation, and browser audio scheduling independently testable. Use injected clocks and deterministic timing fixtures where practical.
- Keep runtime assets local. The rehearsal workflow must work over ordinary local HTTP without internet access.
- Run `python -m pytest`, `python -m ruff check .`, and `python -m ruff format --check .` with the project environment before marking a milestone complete. Record physical-device checks only when they were performed.
