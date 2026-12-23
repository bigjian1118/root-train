# -*- coding: utf-8 -*-
"""判断生产构建是否过期：任一前端源码比 .next/BUILD_ID 新则需要重新 build。
退出码 0 = 构建是最新的；1 = 需要重新构建（含 BUILD_ID 不存在，即被 next dev 覆盖过）。
"""
import pathlib
import sys

web = pathlib.Path(sys.argv[1])
build_id = web / ".next" / "BUILD_ID"
btime = build_id.stat().st_mtime if build_id.exists() else 0.0

latest = 0.0
for d in ("app", "components", "lib", "public"):
    p = web / d
    if p.exists():
        for f in p.rglob("*"):
            if f.is_file():
                m = f.stat().st_mtime
                if m > latest:
                    latest = m

sys.exit(0 if latest <= btime else 1)
