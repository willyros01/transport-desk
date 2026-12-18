"""Keep the lab Cloud Transport Management simulator (pretend SAP BTP, port 8793) attached to the Simulator lifecycle.
The switch in the Simulator window is remembered in ctms/config.json; off = port 8793 closed."""
import json
import os
from pathlib import Path
import subprocess


def supervise_ctms(root, done):
    folder = Path(root) / "ctms"
    setup = folder / "config.json"
    service = Path(__file__).with_name("ctms") / "service.cjs"
    child, current = None, None

    def stop():
        if child and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=2)

    try:
        while not done.is_set():
            try:
                enabled = setup.exists() and json.loads(setup.read_bytes()).get("enabled") is True
                if not enabled:
                    if child is not None:
                        print("Lab Cloud Transport Management switched off: port 8793 is closed.", flush=True)
                    stop()
                    child, current = None, None
                elif child is None or child.poll() is not None:
                    stop()
                    child = subprocess.Popen([os.environ.get("TD_LAB_NODE", "node"), str(service), str(folder)],
                                             stdin=subprocess.DEVNULL)
            except (OSError, ValueError) as error:
                print(f"Lab Cloud Transport Management is unavailable: {type(error).__name__}. Check their setup.", flush=True)
            done.wait(1)
    finally:
        stop()
