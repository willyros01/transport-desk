"""Keep the lab OIDC provider attached to the Simulator lifecycle."""
import json
import os
from pathlib import Path
import subprocess


def supervise_sso(root, done):
    setup = Path(root) / "sso" / "config.json"
    provider = Path(__file__).with_name("sso") / "provider.mjs"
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
                config = setup.read_bytes() if setup.exists() else None
                if config is None or not json.loads(config).get("enabled"):
                    stop()
                    child, current = None, None
                elif config != current or child is None or child.poll() is not None:
                    stop()
                    child = subprocess.Popen([os.environ.get("TD_LAB_NODE", "node"), str(provider), str(setup)],
                                             stdin=subprocess.DEVNULL)
                    current = config
            except (OSError, ValueError) as error:
                print(f"Lab SSO is unavailable: {type(error).__name__}. Check its setup.", flush=True)
            done.wait(2)
    finally:
        stop()
