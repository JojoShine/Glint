"""Publish the three signed Tauri artifacts, making the new version visible last."""
import base64
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

import oss2

BUCKET = "tbtparent-me"
ENDPOINT = "oss-cn-hangzhou.aliyuncs.com"
PREFIX = "Download/glint"
ORIGIN = f"https://{BUCKET}.{ENDPOINT}/{PREFIX}"
VERSION = json.loads(Path("package.json").read_text())["version"]
PLATFORMS = ("darwin-aarch64", "darwin-x86_64", "windows-x86_64")


def version_tuple(value):
    if not re.fullmatch(r"\d+\.\d+\.\d+", value):
        raise ValueError(f"Invalid release version {value}")
    return tuple(map(int, value.split(".")))


def collect():
    platforms, files = {}, {}
    for platform in PLATFORMS:
        folder = Path("packages") / platform
        windows = platform.startswith("windows")
        installer, = folder.rglob("*-setup.exe" if windows else "*.dmg")
        if windows:
            update = installer
        else:
            update, = folder.rglob("*.app.tar.gz")
        sig_path = Path(str(update) + ".sig")
        signature = sig_path.read_text().strip()
        signed = base64.b64decode(signature, validate=True).decode().splitlines()
        if len(signed) != 4 or f"version:{VERSION}" not in signed[2].split("\t"):
            raise ValueError(f"Missing signed version for {platform}")
        for path in [installer, update, sig_path]:
            files[f"{VERSION}/{platform}/{path.name}"] = path
        base = f"{ORIGIN}/{VERSION}/{platform}"
        platforms[platform] = {
            "url": f"{base}/{update.name}",
            "signature": signature,
            "installer": f"{base}/{installer.name}",
            "sha256": hashlib.sha256(installer.read_bytes()).hexdigest(),
        }
    return platforms, files


def main():
    version = version_tuple(VERSION)
    platforms, files = collect()
    try:
        with urlopen(f"{ORIGIN}/latest.json", timeout=20) as response:
            if version_tuple(json.load(response)["version"]) >= version:
                raise ValueError("OSS already has this version or a newer one")
    except HTTPError as exc:
        if exc.code != 404:
            raise
    auth = oss2.AuthV4(os.environ["OSS_ACCESS_KEY_ID"], os.environ["OSS_ACCESS_KEY_SECRET"])
    bucket = oss2.Bucket(auth, f"https://{ENDPOINT}", BUCKET, region="cn-hangzhou")

    def put(name, data, latest=False):
        headers = {"Content-Type": "application/json" if name.endswith(".json") else "application/octet-stream"}
        if latest:
            headers["Cache-Control"] = "no-cache"
        else:
            headers["x-oss-forbid-overwrite"] = "true"
        try:
            bucket.put_object(f"{PREFIX}/{name}", data, headers=headers)
        except oss2.exceptions.ServerError as exc:
            if latest or exc.status != 409:
                raise
        # Verify the public URL, including identical files from a partially completed run.
        with urlopen(f"{ORIGIN}/{name}", timeout=60) as response:
            if response.read() != data:
                raise ValueError(f"Published bytes differ for {name}")
        print(f"{ORIGIN}/{name}")

    for name, path in files.items():
        put(name, path.read_bytes())
    manifest = json.dumps({
        "version": VERSION,
        "notes": f"Glint v{VERSION}",
        "pub_date": datetime.fromtimestamp(int(os.environ["RELEASE_TIME"]), timezone.utc).isoformat(),
        "platforms": platforms,
    }, indent=2).encode()
    put(f"{VERSION}/manifest.json", manifest)
    put("latest.json", manifest, latest=True)


if __name__ == "__main__":
    main()
