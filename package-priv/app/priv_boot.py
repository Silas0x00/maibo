#!/usr/bin/env python3
"""脉搏 Maibo（特权版）服务启动入口：安装特权采集补丁后启动原服务。

仅由 package-priv/cmd/main 以应用账号调用；商店版不包含本文件。
"""
import os
import sys

APP_DIR = os.path.dirname(os.path.abspath(__file__))
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)

from maibo import priv_patch  # noqa: E402

priv_patch.install()

import server  # noqa: E402

if __name__ == "__main__":
    server.main()
