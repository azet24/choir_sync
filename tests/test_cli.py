import subprocess
import sys
from importlib.metadata import version


def test_module_help():
    result = subprocess.run(
        [sys.executable, "-m", "choir_sync", "--help"],
        capture_output=True,
        text=True,
        check=True,
    )

    assert "ChoirSync local Wi-Fi choir rehearsal" in result.stdout
    assert "--version" in result.stdout


def test_module_reports_installed_version():
    result = subprocess.run(
        [sys.executable, "-m", "choir_sync", "--version"],
        capture_output=True,
        text=True,
        check=True,
    )

    assert result.stdout.strip() == f"ChoirSync {version('choir-sync')}"
