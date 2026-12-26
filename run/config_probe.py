# -*- coding: utf-8 -*-
"""启动脚本辅助：读取 app/.env，输出是否需要拉起本地模型服务的开关。

由 run\\启动.bat 通过 for /f 调用，stdout 每行 "KEY=VALUE"：
  EMBED_LOCAL=1/0   嵌入服务是否走本机（EMBEDDING_BASE_URL 主机是否为回环地址）
  FACE_LOCAL=1/0    视频分析是否走本机 py-feat 网关（FACE_PROVIDER 是否为 pyfeat）

配置项取值优先级：进程环境变量 > app/.env > 代码默认值（与 server/config.py 一致）。
"""
import os
import sys
import urllib.parse

_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}


def _read_env_file(path: str) -> dict:
    values = {}
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                    value = value[1:-1]
                values[key.strip()] = value
    except OSError:
        pass
    return values


def main() -> int:
    env_path = sys.argv[1] if len(sys.argv) > 1 else ".env"
    file_values = _read_env_file(env_path)

    def get(key: str, default: str = "") -> str:
        if key in os.environ:
            return os.environ[key]
        return file_values.get(key, default)

    embed_url = get("EMBEDDING_BASE_URL", "http://127.0.0.1:8001/v1")
    try:
        host = (urllib.parse.urlparse(embed_url).hostname or "").lower()
    except ValueError:
        host = ""
    embed_local = 1 if host in _LOOPBACK_HOSTS else 0

    face_provider = get("FACE_PROVIDER", "pyfeat").strip().lower()
    face_local = 1 if face_provider == "pyfeat" else 0

    print(f"EMBED_LOCAL={embed_local}")
    print(f"FACE_LOCAL={face_local}")
    return 0


if __name__ == "__main__":
    sys.exit(main())