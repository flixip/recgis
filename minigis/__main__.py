"""`python -m minigis …` 就是 `mgis …`：不装包也能用。
"""
import sys

from minigis.cli import main

if __name__ == "__main__":
    sys.exit(main())
