"""spotmeasure 启动入口：python -m spotmeasure"""

from __future__ import annotations

import sys

from PySide6.QtWidgets import QApplication

from .app.main_window import MainWindow


def main() -> int:
    app = QApplication(sys.argv)
    app.setApplicationName("spotmeasure")
    win = MainWindow()
    win.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
