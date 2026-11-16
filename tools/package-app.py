"""Compatibility entry point for the single generic application release."""
from pathlib import Path
import runpy
runpy.run_path(str(Path(__file__).with_name("package-rust.py")), run_name="__main__")
