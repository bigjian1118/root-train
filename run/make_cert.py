# -*- coding: utf-8 -*-
"""XinXinXR - 自签名 HTTPS 证书生成（供 https_proxy.js 使用）

为什么需要：浏览器只在"安全上下文"（https 或 localhost）下开放摄像头 API，
局域网访问者用 http://IP:6006 无法授权摄像头，故本机加一层 HTTPS 反代。

策略：
- 证书 SAN 包含 localhost / 127.0.0.1 / 当前检测到的局域网 IP；
- 已存在且 IP 未变化则跳过（幂等，可被启动.bat 每次调用）；
- 换网络导致 IP 变化时自动重签，访问者重新接受一次证书警告即可。
"""
import datetime
import json
import pathlib
import socket
import sys

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

CERT_DIR = pathlib.Path(__file__).resolve().parent / "cert"
KEY_PATH = CERT_DIR / "server.key"
CRT_PATH = CERT_DIR / "server.crt"
META_PATH = CERT_DIR / "meta.json"


def detect_lan_ip():
    """通过 UDP 路由表探测本机默认出口 IPv4（不会真的发包）。失败返回 None。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return None
    finally:
        sock.close()


def cert_matches_current_ip(lan_ip):
    """已有证书是否覆盖了当前 IP（比对签发时记录的 meta.json）。"""
    if not (KEY_PATH.exists() and CRT_PATH.exists() and META_PATH.exists()):
        return False
    try:
        return json.loads(META_PATH.read_text(encoding="utf-8")).get("ip") == lan_ip
    except (ValueError, OSError):
        return False


def generate_cert(lan_ip):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, lan_ip)])
    san = x509.SubjectAlternativeName([
        x509.DNSName("localhost"),
        x509.IPAddress(ipaddress_of("127.0.0.1")),
        x509.IPAddress(ipaddress_of(lan_ip)),
    ])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=3650))
        .add_extension(san, critical=False)
        .add_extension(
            x509.BasicConstraints(ca=True, path_length=None), critical=True
        )
        .sign(private_key, hashes.SHA256())
    )
    CERT_DIR.mkdir(parents=True, exist_ok=True)
    KEY_PATH.write_bytes(
        private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    CRT_PATH.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    META_PATH.write_text(json.dumps({"ip": lan_ip}), encoding="utf-8")


def ipaddress_of(text):
    import ipaddress

    return ipaddress.ip_address(text)


def main():
    lan_ip = detect_lan_ip() or "127.0.0.1"
    if cert_matches_current_ip(lan_ip):
        print(f"[OK] HTTPS cert up to date (ip={lan_ip})")
        return 0
    generate_cert(lan_ip)
    print(f"[OK] HTTPS cert generated (ip={lan_ip}) -> {CRT_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
