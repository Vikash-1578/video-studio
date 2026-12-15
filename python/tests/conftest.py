import sys
from pathlib import Path

# The workers import their helpers as top-level modules from python/.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
