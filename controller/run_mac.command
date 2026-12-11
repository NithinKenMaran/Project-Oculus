#!/bin/bash
# Double-click on macOS (first time: right-click > Open). Creates a venv once, then launches the GUI.
cd "$(dirname "$0")"
if [ ! -d .venv ]; then
  python3 -m venv .venv && ./.venv/bin/pip install -q -r requirements.txt
fi
./.venv/bin/python oculus_controller.py "$@"
