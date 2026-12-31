#!/usr/bin/env python3
"""Bounded, non-executing archive inspection and cooperative profile locks."""
import contextlib
import datetime
import fcntl
import gzip
import hashlib
import json
import math
import os
import pathlib
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unicodedata

SHA_40_RE = re.compile(r"^[0-9a-f]{40}$")
WAIT_SECONDS_RE = re.compile(r"\A(?:\d+(?:\.\d+)?|\.\d+)\Z", re.ASCII)
MAX_POSIX_PID = 2_147_483_647
LEASE_KEYS = ("acquiredAt", "expiresAt", "leaseId", "operation", "owner", "pid", "schemaVersion")
LEASE_OPERATIONS = frozenset(("sync", "restart", "cdp-verify", "unlock"))
SYNC_SOURCE_FILENAME = ".materialize-source.json"
MAX_SYNC_SOURCE_BYTES = 256 * 1024
WAIT_LOG_INTERVAL_SECONDS = 30.0


class ActiveUpgradeLockError(ValueError):
    """Raised only when operation.lock is valid JSON owned by a live PID."""


def _parse_wait_seconds(raw: str) -> float:
    text = str(raw)
    if not WAIT_SECONDS_RE.match(text):
        raise ValueError(f"invalid --wait seconds: {raw}")
    value = float(text)
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"invalid --wait seconds: {raw}")
    return value


def _poll_interval_seconds() -> float:
    raw = os.environ.get("OMNIMUX_LOCK_POLL_MS", "1000")
    try:
        ms = float(raw)
    except ValueError:
        return 1.0
    if not math.isfinite(ms):
        return 1.0
    return max(0.01, min(ms / 1000.0, 5.0))


def _parse_lock_cli_args(args: list[str]) -> tuple[float, list[str]]:
    wait_seconds = 0.0
    rest: list[str] = []
    idx = 0
    while idx < len(args):
        token = args[idx]
        if token == "--wait":
            if idx + 1 >= len(args):
                raise ValueError("--wait requires a non-negative number of seconds")
            wait_seconds = _parse_wait_seconds(args[idx + 1])
            idx += 2
            continue
        if token.startswith("--wait="):
            wait_seconds = _parse_wait_seconds(token.split("=", 1)[1])
            idx += 1
            continue
        rest.append(token)
        idx += 1
    return wait_seconds, rest


def _assert_no_symlink_under(root_dir: pathlib.Path, rel_parts: tuple[str, ...], label: str) -> pathlib.Path:
    current = root_dir
    for idx, part in enumerate(rel_parts):
        current = current / part
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode):
            raise ValueError(f"{label} contains symlink component: {current}")
        is_last = idx == len(rel_parts) - 1
        if is_last:
            if not stat.S_ISREG(info.st_mode):
                raise ValueError(f"{label} is not a regular non-symlink file: {current}")
        elif not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"{label} ancestor is not a directory: {current}")
    return current


def _read_regular_file_bytes(path: pathlib.Path, label: str, max_bytes: int | None = None) -> tuple[str, bytes]:
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise ValueError(f"{label} is not a regular non-symlink file: {path}")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode):
            raise ValueError(f"{label} changed during read: {path}")
        if max_bytes is not None and opened.st_size > max_bytes:
            raise ValueError(f"{label} exceeds size limit: {path}")
        digest = hashlib.sha256()
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            total += len(chunk)
            if max_bytes is not None and total > max_bytes:
                raise ValueError(f"{label} exceeds size limit: {path}")
            digest.update(chunk)
            chunks.append(chunk)
        return digest.hexdigest(), b"".join(chunks)
    finally:
        os.close(fd)


def _sha256_regular_file(path: pathlib.Path, label: str) -> str:
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise ValueError(f"{label} is not a regular non-symlink file: {path}")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode):
            raise ValueError(f"{label} changed during read: {path}")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            digest.update(chunk)
        return digest.hexdigest()
    finally:
        os.close(fd)


def _fsync_dir(path: pathlib.Path) -> None:
    dir_fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)


def _is_inside_dir(root_real: str, target_real: str) -> bool:
    try:
        rel = os.path.relpath(target_real, root_real)
    except ValueError:
        return False
    return rel not in ("", ".") and rel != ".." and not rel.startswith(f"..{os.sep}") and not os.path.isabs(rel)


def _resolve_installed_package_dir(profile_real: pathlib.Path, name: str) -> pathlib.Path | None:
    modules_dir = profile_real / "node_modules"
    try:
        modules_info = modules_dir.lstat()
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(modules_info.st_mode) or not stat.S_ISDIR(modules_info.st_mode):
        return None
    modules_real = os.path.realpath(modules_dir)
    if not _is_inside_dir(str(profile_real), modules_real):
        return None
    installed_path = modules_dir / name
    if not installed_path.exists() and not installed_path.is_symlink():
        return None
    installed_real = os.path.realpath(installed_path)
    if not _is_inside_dir(modules_real, installed_real):
        return None
    pkg_dir = pathlib.Path(installed_real)
    return pkg_dir if pkg_dir.is_dir() else None


def _sha_covers(repo_root: str | None, target_sha: str, recorded_sha: object) -> bool:
    if not isinstance(recorded_sha, str) or not SHA_40_RE.match(recorded_sha):
        return False
    if not SHA_40_RE.match(target_sha):
        return False
    if recorded_sha == target_sha:
        return True
    if not repo_root:
        return False
    probe = subprocess.run(
        ["git", "-C", repo_root, "merge-base", "--is-ancestor", target_sha, recorded_sha],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return probe.returncode == 0


def _read_sync_source(snapshots_dir: pathlib.Path) -> dict | None:
    source_file = snapshots_dir / SYNC_SOURCE_FILENAME
    try:
        info = source_file.lstat()
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SYNC_SOURCE_BYTES:
        return None
    fd = os.open(source_file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode) or opened.st_size > MAX_SYNC_SOURCE_BYTES:
            return None
        raw = os.read(fd, MAX_SYNC_SOURCE_BYTES + 1)
        if len(raw) > MAX_SYNC_SOURCE_BYTES:
            return None
        parsed = strict_json(raw)
    except (ValueError, OSError):
        return None
    finally:
        os.close(fd)
    if not isinstance(parsed, dict) or parsed.get("schemaVersion") != 1:
        return None
    if not isinstance(parsed.get("plugins"), dict):
        return None
    return parsed


def _check_sync_source(request: dict) -> dict:
    if request.get("allowUnmerged"):
        return {"covered": False, "reason": "allow-unmerged"}
    source_sha = request.get("sourceSha")
    if not isinstance(source_sha, str) or not SHA_40_RE.match(source_sha):
        return {"covered": False, "reason": "invalid-source-sha"}
    repo_root = request.get("repoRoot") if isinstance(request.get("repoRoot"), str) else None
    profiles = request.get("profiles")
    if not isinstance(profiles, list) or not profiles:
        return {"covered": False, "reason": "no-profiles"}

    for item in profiles:
        if not isinstance(item, dict) or not isinstance(item.get("profile"), str):
            return {"covered": False, "reason": "invalid-profile-entry"}
        profile_real = pathlib.Path(os.path.realpath(item["profile"]))
        snapshots_dir = profile_real / ".materialize-snapshots"
        try:
            snap_info = snapshots_dir.lstat()
        except FileNotFoundError:
            return {"covered": False, "reason": f"missing-snapshots:{profile_real}"}
        if stat.S_ISLNK(snap_info.st_mode) or not stat.S_ISDIR(snap_info.st_mode):
            return {"covered": False, "reason": f"unsafe-snapshots:{profile_real}"}
        record = _read_sync_source(snapshots_dir)
        if record is None:
            return {"covered": False, "reason": f"missing-provenance:{profile_real}"}

        plugins = item.get("plugins")
        if not isinstance(plugins, list) or not plugins:
            return {"covered": False, "reason": "no-plugins"}
        recorded_plugins = record["plugins"]
        for name in plugins:
            if not isinstance(name, str) or not name or "/" in name or "\\" in name or name in (".", ".."):
                return {"covered": False, "reason": f"invalid-plugin:{name}"}
            entry = recorded_plugins.get(name)
            if not isinstance(entry, dict):
                return {"covered": False, "reason": f"missing-plugin-record:{name}"}
            if not _sha_covers(repo_root, source_sha, entry.get("sourceSha")):
                return {"covered": False, "reason": f"stale-plugin:{name}"}
            installed_dir = _resolve_installed_package_dir(profile_real, name)
            if installed_dir is None:
                return {"covered": False, "reason": f"missing-installed-dir:{name}"}
            installed_pkg = installed_dir / "package.json"
            try:
                snap_pkg = _assert_no_symlink_under(snapshots_dir, ("plugins", name, "package.json"), f"snapshot pkg {name}")
                if _sha256_regular_file(snap_pkg, f"snapshot pkg {name}") != entry.get("pkgSha256"):
                    return {"covered": False, "reason": f"snapshot-pkg-drift:{name}"}
                if _sha256_regular_file(installed_pkg, f"installed pkg {name}") != entry.get("installedPkgSha256"):
                    return {"covered": False, "reason": f"installed-pkg-drift:{name}"}
                entry_rel = entry.get("entry")
                if not isinstance(entry_rel, str) or not entry_rel:
                    return {"covered": False, "reason": f"missing-entry-record:{name}"}
                installed_entry = pathlib.Path(os.path.realpath(installed_dir / entry_rel))
                if not _is_inside_dir(str(installed_dir), str(installed_entry)):
                    return {"covered": False, "reason": f"entry-escape:{name}"}
                if _sha256_regular_file(installed_entry, f"installed entry {name}") != entry.get("entrySha256"):
                    return {"covered": False, "reason": f"installed-entry-drift:{name}"}
                client_sha = entry.get("clientSha256")
                client_candidate = installed_dir / "lib" / "client.js"
                if isinstance(client_sha, str) and client_sha:
                    client_file = pathlib.Path(os.path.realpath(client_candidate))
                    if not _is_inside_dir(str(installed_dir), str(client_file)):
                        return {"covered": False, "reason": f"client-escape:{name}"}
                    if _sha256_regular_file(client_file, f"installed client {name}") != client_sha:
                        return {"covered": False, "reason": f"installed-client-drift:{name}"}
                elif client_candidate.exists() or client_candidate.is_symlink():
                    return {"covered": False, "reason": f"unexpected-client-bundle:{name}"}
            except (ValueError, OSError):
                return {"covered": False, "reason": f"artifact-unverified:{name}"}

        if item.get("fullScope"):
            if not _sha_covers(repo_root, source_sha, record.get("dshUiKitSha")):
                return {"covered": False, "reason": "stale-dsh-ui-kit"}
            if not _sha_covers(repo_root, source_sha, record.get("presetsSha")):
                return {"covered": False, "reason": "stale-presets"}
            kit_index_sha = record.get("dshUiKitIndexSha256")
            if not isinstance(kit_index_sha, str) or not kit_index_sha:
                return {"covered": False, "reason": "missing-dsh-ui-kit-digest"}
            try:
                kit_index = _assert_no_symlink_under(snapshots_dir, ("plugins", "dsh-ui-kit", "lib", "index.js"), "dsh-ui-kit index")
                if _sha256_regular_file(kit_index, "dsh-ui-kit index") != kit_index_sha:
                    return {"covered": False, "reason": "dsh-ui-kit-drift"}
            except (ValueError, OSError):
                return {"covered": False, "reason": "dsh-ui-kit-unverified"}

    return {"covered": True, "sourceSha": source_sha}


def _record_sync_source(request: dict) -> dict:
    if request.get("allowUnmerged"):
        return {"recorded": 0, "reason": "allow-unmerged"}
    source_sha = request.get("sourceSha")
    if not isinstance(source_sha, str) or not SHA_40_RE.match(source_sha):
        return {"recorded": 0, "reason": "invalid-source-sha"}
    profiles = request.get("profiles")
    if not isinstance(profiles, list):
        return {"recorded": 0, "reason": "invalid-profiles"}

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    recorded_count = 0
    for item in profiles:
        if not isinstance(item, dict) or not isinstance(item.get("profile"), str):
            continue
        profile_real = pathlib.Path(os.path.realpath(item["profile"]))
        snapshots_dir = profile_real / ".materialize-snapshots"
        try:
            snap_info = snapshots_dir.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(snap_info.st_mode) or not stat.S_ISDIR(snap_info.st_mode):
            raise ValueError(f"unsafe snapshots directory: {snapshots_dir}")
        source_file = snapshots_dir / SYNC_SOURCE_FILENAME
        if source_file.is_symlink():
            raise ValueError(f"unsafe sync source symlink: {source_file}")

        existing = _read_sync_source(snapshots_dir)
        record = {
            "schemaVersion": 1,
            "updatedAt": now_iso,
            "plugins": dict(existing["plugins"]) if existing else {},
        }
        if existing and isinstance(existing.get("dshUiKitSha"), str):
            record["dshUiKitSha"] = existing["dshUiKitSha"]
        if existing and isinstance(existing.get("dshUiKitIndexSha256"), str):
            record["dshUiKitIndexSha256"] = existing["dshUiKitIndexSha256"]
        if existing and isinstance(existing.get("presetsSha"), str):
            record["presetsSha"] = existing["presetsSha"]

        changed = False
        for name in item.get("plugins") or []:
            if not isinstance(name, str) or not name or "/" in name or "\\" in name or name in (".", ".."):
                continue
            installed_dir = _resolve_installed_package_dir(profile_real, name)
            if installed_dir is None:
                continue
            installed_pkg = installed_dir / "package.json"
            try:
                snap_pkg = _assert_no_symlink_under(snapshots_dir, ("plugins", name, "package.json"), f"snapshot pkg {name}")
                pkg_sha = _sha256_regular_file(snap_pkg, f"snapshot pkg {name}")
                installed_pkg_sha, installed_pkg_bytes = _read_regular_file_bytes(installed_pkg, f"installed pkg {name}", MAX_SYNC_SOURCE_BYTES)
                pkg_data = strict_json(installed_pkg_bytes)
                entry_rel = pkg_data.get("main") if isinstance(pkg_data, dict) and isinstance(pkg_data.get("main"), str) else "index.js"
                installed_entry = pathlib.Path(os.path.realpath(installed_dir / entry_rel))
                if not _is_inside_dir(str(installed_dir), str(installed_entry)):
                    continue
                entry_sha = _sha256_regular_file(installed_entry, f"installed entry {name}")
                client_sha = None
                client_candidate = installed_dir / "lib" / "client.js"
                if client_candidate.exists() or client_candidate.is_symlink():
                    client_real = pathlib.Path(os.path.realpath(client_candidate))
                    if not _is_inside_dir(str(installed_dir), str(client_real)):
                        continue
                    client_sha = _sha256_regular_file(client_real, f"installed client {name}")
            except (ValueError, OSError):
                continue

            plugin_record = {
                "sourceSha": source_sha,
                "pkgSha256": pkg_sha,
                "installedPkgSha256": installed_pkg_sha,
                "entry": entry_rel,
                "entrySha256": entry_sha,
                "syncedAt": now_iso,
            }
            if client_sha:
                plugin_record["clientSha256"] = client_sha
            record["plugins"][name] = plugin_record
            changed = True

        if item.get("fullScope"):
            try:
                kit_index = _assert_no_symlink_under(snapshots_dir, ("plugins", "dsh-ui-kit", "lib", "index.js"), "dsh-ui-kit index")
                record["dshUiKitIndexSha256"] = _sha256_regular_file(kit_index, "dsh-ui-kit index")
                record["dshUiKitSha"] = source_sha
                record["presetsSha"] = source_sha
                changed = True
            except (ValueError, OSError):
                pass

        if not changed:
            continue

        payload = (json.dumps(record, indent=2, sort_keys=True) + "\n").encode("utf-8")
        fd, tmp_name = tempfile.mkstemp(prefix=".materialize-source.tmp.", dir=str(snapshots_dir))
        try:
            os.fchmod(fd, 0o600)
            offset = 0
            while offset < len(payload):
                offset += os.write(fd, payload[offset:])
            os.fsync(fd)
            os.close(fd)
            fd = -1
            try:
                existing_info = source_file.lstat()
            except FileNotFoundError:
                existing_info = None
            if existing_info is not None and (stat.S_ISLNK(existing_info.st_mode) or not stat.S_ISREG(existing_info.st_mode)):
                raise ValueError(f"unsafe sync source target: {source_file}")
            os.replace(tmp_name, source_file)
            _fsync_dir(snapshots_dir)
            recorded_count += 1
        except BaseException:
            if fd >= 0:
                os.close(fd)
            with contextlib.suppress(OSError):
                os.unlink(tmp_name)
            raise

    return {"recorded": recorded_count, "sourceSha": source_sha}

LIMITS = {"compressed": 128 << 20, "decoded": 544 << 20,
          "payload": 512 << 20, "file": 128 << 20,
          "members": 10000, "path": 1024, "depth": 32, "json": 1 << 20}
MAX_JSON_DEPTH = 64


def _check_json_depth(text: str, max_depth: int = MAX_JSON_DEPTH) -> None:
    depth = 0
    in_string = False
    escaped = False
    for ch in text:
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch in "{[":
            depth += 1
            if depth > max_depth:
                raise ValueError(f"JSON nesting depth exceeds {max_depth}")
        elif ch in "}]":
            if depth > 0:
                depth -= 1


def strict_json(raw: bytes, max_depth: int = MAX_JSON_DEPTH) -> object:
    """Decode unambiguous UTF-8 JSON, including nested objects."""
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("duplicate JSON key")
            result[key] = value
        return result

    def constant(value):
        raise ValueError("non-finite JSON value")

    text = raw.decode("utf-8")
    if text.count("{") + text.count("[") > max_depth:
        _check_json_depth(text, max_depth)
    try:
        return json.loads(text, object_pairs_hook=pairs,
                          parse_constant=constant)
    except RecursionError as error:
        raise ValueError("JSON nesting too deep") from error


def safe_path(path: str, missing: bool = False) -> pathlib.Path:
    """Require absolute, canonical, non-symlink ancestors."""
    value = pathlib.Path(path)
    if not value.is_absolute() or any(p in ("", ".", "..") for p in path.split("/")[1:]):
        raise ValueError("non-canonical path")
    current = pathlib.Path(value.anchor)
    for part in value.parts[1:]:
        current /= part
        try:
            info = current.lstat()
        except FileNotFoundError:
            if missing:
                continue
            raise
        if stat.S_ISLNK(info.st_mode):
            raise ValueError("symlink ancestor")
    return value


def identity(info: os.stat_result) -> list:
    """Return a JSON-serializable file/directory identity tuple."""
    return [str(v) for v in (info.st_dev, info.st_ino, info.st_size,
                            info.st_mtime_ns, info.st_ctime_ns)]


class DirectoryAnchor:
    """Hold every ancestor descriptor and verify its name binding."""

    def __init__(self, path: str):
        safe_path(path)
        self.fds = [os.open('/', os.O_RDONLY | os.O_DIRECTORY)]
        self.bindings = []
        try:
            for part in pathlib.Path(path).parts[1:]:
                parent = self.fds[-1]
                fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                             dir_fd=parent)
                self.fds.append(fd)
                self.bindings.append((parent, part, fd))
            self.fd = self.fds[-1]
            self.verify()
        except BaseException:
            self.close()
            raise

    def verify(self) -> None:
        for parent, name, fd in self.bindings:
            actual = os.stat(name, dir_fd=parent, follow_symlinks=False)
            held = os.fstat(fd)
            if (actual.st_dev, actual.st_ino) != (held.st_dev, held.st_ino) or not stat.S_ISDIR(actual.st_mode):
                raise ValueError('ancestor binding drift')

    def close(self) -> None:
        for fd in reversed(self.fds):
            os.close(fd)
        self.fds = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


@contextlib.contextmanager
def child_anchor(parent: DirectoryAnchor, name: str, create: bool = False):
    """Extend a held ancestor chain without reopening an absolute path."""
    if name in ('', '.', '..') or '/' in name:
        raise ValueError('invalid directory component')
    parent.verify()
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent.fd)
            os.fsync(parent.fd)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent.fd)
    child = DirectoryAnchor.__new__(DirectoryAnchor)
    child.fd = fd
    child.fds = [fd]
    child.bindings = parent.bindings + [(parent.fd, name, fd)]
    try:
        child.verify()
        yield child
        child.verify()
    finally:
        child.close()


def verify_leaf(parent: DirectoryAnchor, name: str, expected: list) -> None:
    parent.verify()
    if identity(os.stat(name, dir_fd=parent.fd, follow_symlinks=False)) != expected:
        raise ValueError('preparation leaf binding drift')


def copy_entry(source: DirectoryAnchor, name: str, target: DirectoryAnchor, destination: str) -> None:
    """Copy ordinary bytes/modes while holding both complete ancestor chains."""
    source.verify()
    target.verify()
    before = os.stat(name, dir_fd=source.fd, follow_symlinks=False)
    if stat.S_ISDIR(before.st_mode):
        with child_anchor(source, name) as a:
            os.mkdir(destination, 0o700, dir_fd=target.fd)
            with child_anchor(target, destination) as b:
                inventory = sorted(os.listdir(a.fd))
                a.verify()
                b.verify()
                for member in inventory:
                    copy_entry(a, member, b, member)
                if inventory != sorted(os.listdir(a.fd)):
                    raise ValueError('source inventory drift')
                os.fchmod(b.fd, stat.S_IMODE(before.st_mode))
                os.fsync(b.fd)
        verify_leaf(source, name, identity(before))
    elif stat.S_ISREG(before.st_mode):
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=source.fd)
        with os.fdopen(fd, 'rb') as stream:
            if identity(os.fstat(fd)) != identity(before):
                raise ValueError('source file binding drift')
            output = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=target.fd)
            with os.fdopen(output, 'wb') as writer:
                source.verify()
                target.verify()
                length = 0
                while chunk := stream.read(65536):
                    length += len(chunk)
                    if length > before.st_size:
                        raise ValueError('source grew during preparation')
                    writer.write(chunk)
                if length != before.st_size:
                    raise ValueError('source truncated during preparation')
                writer.flush()
                os.fchmod(output, stat.S_IMODE(before.st_mode))
                os.fsync(output)
                copied = identity(os.fstat(output))
            verify_leaf(source, name, identity(before))
            if identity(os.fstat(fd)) != identity(before):
                raise ValueError('source content drift')
            verify_leaf(target, destination, copied)
    else:
        raise ValueError('non-ordinary preparation source')
    os.fsync(target.fd)
    source.verify()
    target.verify()


def sync_anchor(anchor: DirectoryAnchor) -> None:
    """Fsync a complete tree without following installation symlinks."""
    anchor.verify()
    inventory = sorted(os.listdir(anchor.fd))
    for name in inventory:
        before = os.stat(name, dir_fd=anchor.fd, follow_symlinks=False)
        if stat.S_ISDIR(before.st_mode):
            with child_anchor(anchor, name) as child:
                sync_anchor(child)
        elif stat.S_ISREG(before.st_mode):
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=anchor.fd)
            try:
                if identity(os.fstat(fd)) != identity(before):
                    raise ValueError('sync leaf binding drift')
                os.fsync(fd)
            finally:
                os.close(fd)
        elif not stat.S_ISLNK(before.st_mode):
            raise ValueError('special preparation entry')
        verify_leaf(anchor, name, identity(before))
    if inventory != sorted(os.listdir(anchor.fd)):
        raise ValueError('sync inventory drift')
    os.fsync(anchor.fd)
    anchor.verify()


def prepare_files(request: dict) -> dict:
    """Internal anchored candidate copy, write, directory, sync and identity seam."""
    operation = request['operation']
    if operation == 'batch':
        with DirectoryAnchor(request['root']) as anchor:
            for item in request['operations']:
                anchor.verify()
                prepare_files(item)
                anchor.verify()
    elif operation == 'copy':
        source = pathlib.Path(request['source'])
        destination = pathlib.Path(request['destination'])
        safe_path(str(source))
        safe_path(str(destination), missing=True)
        with DirectoryAnchor(str(source.parent)) as a, DirectoryAnchor(str(destination.parent)) as b:
            a.verify()
            b.verify()
            copy_entry(a, source.name, b, destination.name)
    elif operation == 'mkdir':
        target = safe_path(request['path'], missing=True)
        missing = []
        while not target.exists():
            missing.insert(0, target.name)
            target = target.parent
        with contextlib.ExitStack() as stack:
            anchor = stack.enter_context(DirectoryAnchor(str(target)))
            anchor.verify()
            for name in missing:
                anchor = stack.enter_context(child_anchor(anchor, name, create=True))
            os.fsync(anchor.fd)
    elif operation == 'write':
        target = safe_path(request['path'], missing=True)
        text = request['text'].encode('utf-8')
        if len(text) > 16 << 20:
            raise ValueError('preparation text limit')
        with DirectoryAnchor(str(target.parent)) as anchor:
            anchor.verify()
            if request.get('emptyOnly'):
                try:
                    existing = os.open(target.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=anchor.fd)
                except FileNotFoundError:
                    existing = None
                if existing is not None:
                    try:
                        before = identity(os.fstat(existing))
                        if not stat.S_ISREG(os.fstat(existing).st_mode) or os.read(existing, 1):
                            raise ValueError('private config is not empty')
                        verify_leaf(anchor, target.name, before)
                    finally:
                        os.close(existing)
                    return {'verified': True}
            temporary = '.prepare-' + os.urandom(12).hex()
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=anchor.fd)
            try:
                with os.fdopen(fd, 'wb') as stream:
                    stream.write(text)
                    stream.flush()
                    os.fchmod(stream.fileno(), request.get('mode', 0o600))
                    os.fsync(stream.fileno())
                    written = identity(os.fstat(stream.fileno()))
                anchor.verify()
                verify_leaf(anchor, temporary, written)
                os.rename(temporary, target.name, src_dir_fd=anchor.fd, dst_dir_fd=anchor.fd)
                anchor.verify()
                if identity(os.stat(target.name, dir_fd=anchor.fd, follow_symlinks=False))[:4] != written[:4]:
                    raise ValueError('published preparation leaf drift')
                os.fsync(anchor.fd)
            finally:
                try:
                    os.unlink(temporary, dir_fd=anchor.fd)
                except FileNotFoundError:
                    pass
    elif operation == 'sync':
        with DirectoryAnchor(request['path']) as anchor:
            anchor.verify()
            sync_anchor(anchor)
    elif operation == 'identities':
        with contextlib.ExitStack() as stack:
            anchors = [stack.enter_context(DirectoryAnchor(p)) for p in request['paths']]
            result = [[p, identity(os.fstat(a.fd))[:2]] for p, a in zip(request['paths'], anchors)]
            for anchor in anchors:
                anchor.verify()
            if request.get('expected') is not None and result != request['expected']:
                raise ValueError('preparation directory identity drift')
            return {'verified': True, 'identities': result}
    else:
        raise ValueError('unknown preparation operation')
    return {'verified': True}


class BoundedReader:
    """Count actual decompressed bytes, not declared tar sizes."""

    def __init__(self, stream, limit: int):
        self.stream = stream
        self.limit = limit
        self.count = 0

    def read(self, size: int = -1) -> bytes:
        if size < 0 or size > 1 << 20:
            raise ValueError('unbounded stream read')
        chunk = self.stream.read(min(size, self.limit - self.count + 1))
        self.count += len(chunk)
        if self.count > self.limit:
            raise ValueError('decoded tar limit')
        return chunk


class BoundedTarInfo(tarfile.TarInfo):
    """Bound extension allocations made by the standard tar parser."""

    @classmethod
    def fromtarfile(cls, archive):
        try:
            return super().fromtarfile(archive)
        except tarfile.EOFHeaderError:
            if archive.fileobj.read(tarfile.BLOCKSIZE) != b'\0' * tarfile.BLOCKSIZE:
                raise ValueError('missing tar end blocks')
            raise
        except tarfile.HeaderError as error:
            raise ValueError('invalid or truncated tar header') from error

    def _proc_pax(self, archive):
        archive._managed_extension_bytes = getattr(archive, '_managed_extension_bytes', 0) + self.size
        archive._managed_extension_count = getattr(archive, '_managed_extension_count', 0) + 1
        if self.size > 1 << 20 or archive._managed_extension_bytes > 1 << 20 or archive._managed_extension_count > 128:
            raise ValueError('PAX metadata limit')
        return super()._proc_pax(archive)

    def _proc_gnulong(self, archive):
        archive._managed_extension_count = getattr(archive, '_managed_extension_count', 0) + 1
        if self.size > 4096 or archive._managed_extension_count > 128:
            raise ValueError('GNU name metadata limit')
        return super()._proc_gnulong(archive)


class ArchiveGuard:
    """Freeze one archive and extract only verified ordinary members."""

    def __init__(self, limits=None):
        self.limits = dict(LIMITS if limits is None else limits)
        self.request = {}
        self.original = []
        self.frozen = None
        self.manifest = {}

    def freeze(self, request: dict, destination: str = None) -> dict:
        self.request = request
        source = safe_path(request['tarball'])
        if not str(source).endswith(('.tgz', '.tar.gz')):
            raise ValueError('expected local gzip tarball')
        self.frozen = tempfile.TemporaryFile()
        with DirectoryAnchor(str(source.parent)) as parent:
            fd = os.open(source.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent.fd)
            with os.fdopen(fd, 'rb') as stream:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > self.limits['compressed']:
                    raise ValueError('compressed input limit or type')
                self.original = identity(info)
                digest = hashlib.sha256()
                length = 0
                while chunk := stream.read(1 << 20):
                    length += len(chunk)
                    if length > self.limits['compressed']:
                        raise ValueError('compressed input limit')
                    digest.update(chunk)
                    self.frozen.write(chunk)
                if identity(os.fstat(fd)) != self.original:
                    raise ValueError('input drift')
                parent.verify()
        if digest.hexdigest() != request['sha256']:
            raise ValueError('SHA256 mismatch')
        self.recheckInput()
        self.manifest = self._scan()
        if destination is not None:
            target = pathlib.Path(destination)
            with DirectoryAnchor(str(target.parent)) as parent:
                parent.verify()
                fd = os.open(target.name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o400, dir_fd=parent.fd)
                with os.fdopen(fd, 'wb') as output:
                    self.frozen.seek(0)
                    while chunk := self.frozen.read(1 << 20):
                        output.write(chunk)
                    output.flush()
                    os.fsync(output.fileno())
                parent.verify()
                os.fsync(parent.fd)
        return self.manifest

    def _scan(self, root_fd: int = None, bindings: dict = None) -> dict:
        self.frozen.seek(0)
        entries = {}
        folded = {}
        payload = 0
        package = None
        with contextlib.ExitStack() as stack:
            compressed = stack.enter_context(gzip.GzipFile(fileobj=self.frozen, mode='rb'))
            decoded = BoundedReader(compressed, self.limits['decoded'])
            archive = stack.enter_context(tarfile.open(fileobj=decoded, mode='r|',
                                                       tarinfo=BoundedTarInfo))
            for count, member in enumerate(archive, 1):
                archive.members.clear()
                archive._managed_extension_count = 0
                if count > self.limits["members"]:
                    raise ValueError("member limit")
                raw = member.name
                if member.isdir() and raw.endswith("/"):
                    raw = raw[:-1]
                parts = raw.split("/")
                if (not parts or parts[0] != "package" or
                        any(p in ("", ".", "..") for p in parts) or
                        any(ord(c) < 32 or ord(c) == 127 for c in raw) or
                        "\\" in raw or ":" in raw or
                        len(raw.encode("utf-8")) > self.limits["path"] or
                        len(parts) > self.limits["depth"]):
                    raise ValueError("unsafe member path")
                if not (member.isfile() or member.isdir()) or member.issparse():
                    raise ValueError("unsupported member type")
                if member.mode & 0o7000:
                    raise ValueError("special permission bits")
                mode = member.mode & 0o777
                if (mode & 0o500 != 0o500 if member.isdir() else mode & 0o400 != 0o400):
                    raise ValueError("unreadable member")
                if any(key not in ("path", "size", "mtime", "atime", "ctime", "uid", "gid", "uname", "gname")
                       for key in member.pax_headers):
                    raise ValueError("unsupported PAX semantics")
                rel = "/".join(parts[1:])
                if not rel:
                    if not member.isdir():
                        raise ValueError("package root must be directory")
                folded_key = unicodedata.normalize("NFC", rel).casefold()
                if rel in entries or folded_key in folded:
                    raise ValueError("duplicate or normalized member collision")
                folded[folded_key] = rel
                if member.size < 0 or member.size > self.limits["file"]:
                    raise ValueError("single file limit")
                data = bytearray()
                file_hash = hashlib.sha256()
                length = 0
                if member.isfile():
                    payload += member.size
                    if payload > self.limits['payload']:
                        raise ValueError('payload limit')
                    if rel == 'package.json' and member.size > self.limits['json']:
                        raise ValueError('package.json limit')
                    with contextlib.ExitStack() as output_stack:
                        output = None
                        if root_fd is not None:
                            parent_name, _, name = rel.rpartition('/')
                            parent_fd = self._directory(root_fd, parent_name, bindings=bindings)
                            output_stack.callback(os.close, parent_fd)
                            target = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                             0o600, dir_fd=parent_fd)
                            output = output_stack.enter_context(os.fdopen(target, 'wb'))
                        reader = archive.extractfile(member)
                        while chunk := reader.read(1 << 16):
                            length += len(chunk)
                            if length > member.size:
                                raise ValueError('member size mismatch')
                            file_hash.update(chunk)
                            if rel == 'package.json':
                                data.extend(chunk)
                            if output is not None:
                                output.write(chunk)
                        if output is not None:
                            output.flush()
                            os.fchmod(output.fileno(), mode)
                            os.fsync(output.fileno())
                            bindings[rel] = identity(os.fstat(output.fileno()))
                    if length != member.size:
                        raise ValueError('truncated member')
                elif member.size:
                    raise ValueError('directory payload')
                record = {'path': rel, 'type': 'directory' if member.isdir() else 'file',
                          'size': length, 'mode': mode,
                          'sha256': file_hash.hexdigest() if member.isfile() else None}
                entries[rel] = record
                if rel == 'package.json':
                    package = strict_json(data)
            while chunk := archive.fileobj.read(1 << 16):
                if any(chunk):
                    raise ValueError('nonzero tar trailing data')
        for rel in list(entries):
            parents = pathlib.PurePosixPath(rel).parents
            for parent in parents:
                key = str(parent)
                if key == ".":
                    continue
                if key in entries and entries[key]["type"] != "directory":
                    raise ValueError("file/directory conflict")
                folded_key = unicodedata.normalize("NFC", key).casefold()
                if folded_key in folded and folded[folded_key] != key:
                    raise ValueError("normalized parent collision")
                folded[folded_key] = key
                if key not in entries:
                    entries[key] = {"path": key, "type": "directory", "size": 0,
                                    "mode": 0o755, "sha256": None}
        if (not isinstance(package, dict) or package.get("name") != self.request["name"] or
                package.get("version") != self.request["version"]):
            raise ValueError("package identity mismatch")
        records = sorted((entry for key, entry in entries.items() if key), key=lambda item: item["path"])
        digest = hashlib.sha256(json.dumps(records, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        self.manifest = {"entries": records, "digest": digest, "identity": self.original}
        return self.manifest

    def recheckInput(self) -> None:
        path = safe_path(self.request["tarball"])
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
            if identity(os.fstat(stream.fileno())) != self.original:
                raise ValueError("input identity drift")
            digest = hashlib.sha256()
            length = 0
            while chunk := stream.read(1 << 20):
                length += len(chunk)
                if length > self.limits["compressed"]:
                    raise ValueError("input growth")
                digest.update(chunk)
            if digest.hexdigest() != self.request["sha256"] or identity(path.lstat()) != self.original:
                raise ValueError("input content drift")

    def extractVerified(self, destination: str) -> dict:
        root = safe_path(destination, missing=True)
        with DirectoryAnchor(str(root.parent)) as parent:
            parent.verify()
            os.mkdir(root.name, 0o700, dir_fd=parent.fd)
            root_fd = os.open(root.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                              dir_fd=parent.fd)
            try:
                expected = self.manifest
                bindings = {}
                for record in expected['entries']:
                    if record['type'] == 'directory':
                        self._directory(root_fd, record['path'], create=True, bindings=bindings)
                actual = self._scan(root_fd, bindings)
                if actual != expected:
                    raise ValueError('frozen payload drift')
                for record in reversed(expected['entries']):
                    if record['type'] == 'directory':
                        fd = self._directory(root_fd, record['path'], bindings=bindings)
                        try:
                            os.fchmod(fd, record['mode'])
                            os.fsync(fd)
                        finally:
                            os.close(fd)
                self._verify_extraction(root_fd, expected['entries'], bindings)
                os.fsync(root_fd)
                parent.verify()
                held = os.fstat(root_fd)
                named = os.stat(root.name, dir_fd=parent.fd, follow_symlinks=False)
                if (held.st_dev, held.st_ino) != (named.st_dev, named.st_ino):
                    raise ValueError('extraction root drift')
                os.fsync(parent.fd)
            finally:
                os.close(root_fd)
        self.recheckInput()
        return self.manifest

    @staticmethod
    def _verify_extraction(root_fd: int, records: list, bindings: dict) -> None:
        """Check the complete named tree through held, no-follow directory FDs."""
        children = {}
        for record in records:
            parent, _, name = record['path'].rpartition('/')
            children.setdefault(parent, {})[name] = record

        def walk(fd: int, relative: str) -> None:
            expected = children.get(relative, {})
            if set(os.listdir(fd)) != set(expected):
                raise ValueError('extraction inventory drift')
            for name, record in expected.items():
                rel = record['path']
                named = os.stat(name, dir_fd=fd, follow_symlinks=False)
                directory = record['type'] == 'directory'
                if (not stat.S_ISDIR(named.st_mode) if directory else not stat.S_ISREG(named.st_mode)):
                    raise ValueError('extraction entry type drift')
                stamp = identity(named)
                if (stamp[:2] != bindings[rel][:2] if directory else stamp != bindings[rel]):
                    raise ValueError('extraction entry binding drift')
                if stat.S_IMODE(named.st_mode) != record['mode']:
                    raise ValueError('extraction mode drift')
                if directory:
                    child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                    try:
                        if identity(os.fstat(child)) != stamp:
                            raise ValueError('extraction directory binding drift')
                        walk(child, rel)
                    finally:
                        os.close(child)
                if identity(os.stat(name, dir_fd=fd, follow_symlinks=False)) != stamp:
                    raise ValueError('extraction entry changed during verification')
            if set(os.listdir(fd)) != set(expected):
                raise ValueError('extraction inventory drift')

        walk(root_fd, '')

    @staticmethod
    def _directory(root_fd: int, relative: str, create: bool = False, bindings: dict = None) -> int:
        fd = os.dup(root_fd)
        current = []
        try:
            for part in relative.split("/") if relative else []:
                current.append(part)
                if create:
                    try:
                        os.mkdir(part, 0o700, dir_fd=fd)
                    except FileExistsError:
                        pass
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                os.close(fd)
                fd = child
                if bindings is not None:
                    key = '/'.join(current)
                    stamp = identity(os.fstat(fd))
                    if key in bindings and bindings[key][:2] != stamp[:2]:
                        raise ValueError('extraction directory binding drift')
                    bindings.setdefault(key, stamp)
            if create:
                os.close(fd)
                return -1
            return fd
        except BaseException:
            os.close(fd)
            raise

    @staticmethod
    def _upgrade_home_for_profile(profile_path: str) -> pathlib.Path:
        resolved = pathlib.Path(os.path.realpath(profile_path))
        return resolved.parent.parent if resolved.parent.name == "profiles" else resolved.parent

    @staticmethod
    def assert_no_active_upgrade_lock(profile_path: str) -> None:
        """Fail closed if the profile's home has an active or unsafe Dev upgrade lock."""
        home_dir = ArchiveGuard._upgrade_home_for_profile(profile_path)
        control_dir = home_dir.parent / f"{home_dir.name}-upgrade-control"
        try:
            control_info = os.lstat(control_dir)
        except FileNotFoundError:
            return
        if stat.S_ISLNK(control_info.st_mode) or not stat.S_ISDIR(control_info.st_mode):
            raise ValueError(f"Dev upgrade control directory is unsafe: {control_dir}")

        data_dir = control_dir / "data-directory"
        try:
            data_info = os.lstat(data_dir)
        except FileNotFoundError:
            return
        if stat.S_ISLNK(data_info.st_mode) or not stat.S_ISDIR(data_info.st_mode):
            raise ValueError(f"Dev upgrade lock directory is unsafe: {data_dir}")

        lock_path = data_dir / "operation.lock"
        try:
            lock_info = os.lstat(lock_path)
        except FileNotFoundError:
            return
        if stat.S_ISLNK(lock_info.st_mode) or not stat.S_ISREG(lock_info.st_mode) or lock_info.st_size > 8192:
            raise ValueError(f"Dev upgrade lock file is unsafe or oversized: {lock_path}")

        fd = os.open(lock_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        try:
            opened_info = os.fstat(fd)
            if not stat.S_ISREG(opened_info.st_mode) or opened_info.st_size > 8192:
                raise ValueError(f"Dev upgrade lock file changed or oversized: {lock_path}")
            chunks = []
            total = 0
            while total <= 8192:
                chunk = os.read(fd, 8193 - total)
                if not chunk:
                    break
                chunks.append(chunk)
                total += len(chunk)
            if total > 8192:
                raise ValueError(f"Dev upgrade lock file exceeds 8192 bytes: {lock_path}")
            raw = b"".join(chunks)
        finally:
            os.close(fd)

        record = strict_json(raw)
        if not isinstance(record, dict) or sorted(record.keys()) != ["createdAt", "id", "operation", "pid"]:
            raise ValueError(f"Dev upgrade lock record schema is invalid: {lock_path}")
        if (
            not isinstance(record["id"], str) or not record["id"]
            or not isinstance(record["operation"], str) or not record["operation"]
            or not isinstance(record["createdAt"], str) or not record["createdAt"]
            or type(record["pid"]) is not int or record["pid"] <= 0 or record["pid"] > MAX_POSIX_PID
        ):
            raise ValueError(f"Dev upgrade lock record values are invalid: {lock_path}")

        pid = record["pid"]
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return
        except OverflowError as error:
            raise ValueError(f"Dev upgrade lock PID out of range: {lock_path}") from error
        except PermissionError:
            pass
        raise ActiveUpgradeLockError(
            f"共享 Dev 正在执行升级事务 \"{record['operation']}\" (PID {pid}，锁文件 {lock_path})，禁止并发写入或重建 profile"
        )

    @staticmethod
    def _close_fds(fds: list[int]) -> None:
        for fd in fds:
            with contextlib.suppress(OSError):
                os.close(fd)

    @staticmethod
    def _assert_upgrade_locks_clear(profiles: list[str], wait_seconds: float) -> None:
        poll_s = _poll_interval_seconds()
        deadline = time.monotonic() + wait_seconds
        last_log = 0.0
        while True:
            try:
                for profile in profiles:
                    ArchiveGuard.assert_no_active_upgrade_lock(profile)
                return
            except ActiveUpgradeLockError as error:
                remaining = deadline - time.monotonic()
                if wait_seconds <= 0 or remaining <= 0:
                    raise
                now = time.monotonic()
                if last_log == 0.0 or now - last_log >= WAIT_LOG_INTERVAL_SECONDS:
                    print(f"⏳ 等待共享 Dev 锁释放（剩余上限 {int(remaining)}s）：{error}", file=sys.stderr, flush=True)
                    last_log = now
                time.sleep(min(poll_s, remaining))

    @staticmethod
    def withProfileLocks(profiles: list, command: list, wait_seconds: float = 0.0) -> int:
        """Exec a continuation with validated inherited flock descriptors."""
        unique_profiles = sorted(set(os.path.realpath(p) for p in profiles))
        inherited = json.loads(os.environ.get("OMNIMUX_PROFILE_LOCKS", "{}"))
        poll_s = _poll_interval_seconds()
        deadline = time.monotonic() + wait_seconds
        last_log = 0.0

        while True:
            try:
                for profile in unique_profiles:
                    ArchiveGuard.assert_no_active_upgrade_lock(profile)
            except ActiveUpgradeLockError as error:
                remaining = deadline - time.monotonic()
                if wait_seconds <= 0 or remaining <= 0:
                    raise
                now = time.monotonic()
                if last_log == 0.0 or now - last_log >= WAIT_LOG_INTERVAL_SECONDS:
                    print(f"⏳ 等待共享 Dev 锁释放（剩余上限 {int(remaining)}s）：{error}", file=sys.stderr, flush=True)
                    last_log = now
                time.sleep(min(poll_s, remaining))
                continue

            locks = {}
            newly_opened: list[int] = []
            blocked_profile = None
            try:
                for profile in unique_profiles:
                    pathlib.Path(profile).mkdir(parents=True, exist_ok=True)
                    root = safe_path(profile)
                    lock = root / ".materialize.lock"
                    if str(root) in inherited:
                        fd = int(inherited[str(root)])
                        current = os.fstat(fd)
                        expected = lock.lstat()
                        if stat.S_ISLNK(expected.st_mode) or not stat.S_ISREG(expected.st_mode) or not stat.S_ISREG(current.st_mode):
                            raise ValueError("inherited lock file is unsafe or symlink")
                        if (current.st_dev, current.st_ino) != (expected.st_dev, expected.st_ino):
                            raise ValueError("inherited lock inode mismatch")
                        # A separate open must conflict: an unlocked forged FD is not authority.
                        probe = os.open(lock, os.O_RDWR | os.O_NOFOLLOW)
                        try:
                            try:
                                fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            except BlockingIOError:
                                pass
                            else:
                                raise ValueError("inherited FD does not hold lock")
                        finally:
                            os.close(probe)
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    else:
                        fd = _open_persistent_flock_file(str(lock))
                        newly_opened.append(fd)
                        try:
                            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            blocked_profile = str(lock)
                            break
                    locks[str(root)] = fd
            except BaseException:
                ArchiveGuard._close_fds(newly_opened)
                raise

            if blocked_profile is not None:
                ArchiveGuard._close_fds(newly_opened)
                remaining = deadline - time.monotonic()
                if wait_seconds <= 0 or remaining <= 0:
                    raise ValueError(f"共享 Dev 正在执行同步事务（锁文件 {blocked_profile}），禁止并发写入")
                now = time.monotonic()
                if last_log == 0.0 or now - last_log >= WAIT_LOG_INTERVAL_SECONDS:
                    print(f"⏳ 等待其他同步任务释放锁（剩余上限 {int(remaining)}s）：{blocked_profile}", file=sys.stderr, flush=True)
                    last_log = now
                time.sleep(min(poll_s, remaining))
                continue

            # Re-verify upgrade lock after acquiring profile flocks to close the TOCTOU window.
            try:
                for profile in unique_profiles:
                    ArchiveGuard.assert_no_active_upgrade_lock(profile)
            except ActiveUpgradeLockError as error:
                ArchiveGuard._close_fds(newly_opened)
                remaining = deadline - time.monotonic()
                if wait_seconds <= 0 or remaining <= 0:
                    raise
                now = time.monotonic()
                if last_log == 0.0 or now - last_log >= WAIT_LOG_INTERVAL_SECONDS:
                    print(f"⏳ 等待共享 Dev 锁释放（剩余上限 {int(remaining)}s）：{error}", file=sys.stderr, flush=True)
                    last_log = now
                time.sleep(min(poll_s, remaining))
                continue
            except BaseException:
                ArchiveGuard._close_fds(newly_opened)
                raise

            for fd in locks.values():
                os.set_inheritable(fd, True)
            env = dict(os.environ, OMNIMUX_PROFILE_LOCKS=json.dumps(locks))
            return subprocess.call(command, env=env, pass_fds=tuple(locks.values()))


def _open_parent_dir_fd(parent: pathlib.Path) -> int:
    """Open (creating if absent) a non-symlink parent directory as dir_fd."""
    if not os.path.lexists(parent):
        parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    return os.open(parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0))


def _open_persistent_flock_file(lock_file: str) -> int:
    """Open or create a persistent non-symlink lock file anchored via dir_fd."""
    path = pathlib.Path(lock_file)
    parent_fd = _open_parent_dir_fd(path.parent)
    try:
        return _open_dir_persistent_flock(parent_fd, path.name, str(path))
    finally:
        os.close(parent_fd)


def _open_dir_persistent_flock(parent_fd: int, name: str, label: str) -> int:
    try:
        existing_info = os.lstat(name, dir_fd=parent_fd)
    except FileNotFoundError:
        existing_info = None
    if existing_info is not None and (stat.S_ISLNK(existing_info.st_mode) or not stat.S_ISREG(existing_info.st_mode)):
        raise ValueError(f"lock file is unsafe or symlink: {label}")
    # Use O_CREAT|O_EXCL then fallback to avoid macOS APFS O_CREAT|O_NOFOLLOW ENOENT race.
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(
            name,
            os.O_RDWR | os.O_CREAT | os.O_EXCL | nofollow,
            0o600,
            dir_fd=parent_fd,
        )
    except FileExistsError:
        fd = os.open(name, os.O_RDWR | nofollow, dir_fd=parent_fd)
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode):
            raise ValueError(f"lock file changed while opening: {label}")
    except BaseException:
        os.close(fd)
        raise
    return fd


def _parse_utc_iso_ms(raw: object) -> float | None:
    if not isinstance(raw, str) or "T" not in raw:
        return None
    try:
        dt = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        return None
    try:
        ms = dt.timestamp() * 1000.0
    except (OverflowError, OSError, ValueError):
        return None
    if not math.isfinite(ms):
        return None
    return ms


def _validate_lease_record(parsed: object) -> tuple[bool, float | None, str | None]:
    if not isinstance(parsed, dict):
        return False, None, "lease JSON root must be an object"
    if tuple(sorted(parsed.keys())) != LEASE_KEYS:
        return False, None, "lease JSON keys do not match contract"
    schema = parsed.get("schemaVersion")
    if type(schema) is not int or schema != 1:
        return False, None, "lease schemaVersion invalid"
    lease_id = parsed.get("leaseId")
    if not isinstance(lease_id, str) or not lease_id:
        return False, None, "lease leaseId invalid"
    owner = parsed.get("owner")
    if not isinstance(owner, str) or not owner:
        return False, None, "lease owner invalid"
    operation = parsed.get("operation")
    if not isinstance(operation, str) or operation not in LEASE_OPERATIONS:
        return False, None, "lease operation invalid"
    pid = parsed.get("pid")
    if type(pid) is not int or pid <= 0 or pid > MAX_POSIX_PID:
        return False, None, "lease pid invalid"
    if _parse_utc_iso_ms(parsed.get("acquiredAt")) is None:
        return False, None, "lease acquiredAt invalid"
    expires_ms = _parse_utc_iso_ms(parsed.get("expiresAt"))
    if expires_ms is None:
        return False, None, "lease expiresAt invalid"
    return True, expires_ms, None


def _parse_flock_hold_args(args: list[str]) -> tuple[float, str]:
    wait_seconds = 0.0
    positional: list[str] = []
    idx = 0
    while idx < len(args):
        token = args[idx]
        if token == "--non-blocking":
            wait_seconds = 0.0
            idx += 1
            continue
        if token == "--wait":
            if idx + 1 >= len(args):
                raise ValueError("--wait requires a non-negative decimal number")
            wait_seconds = _parse_wait_seconds(args[idx + 1])
            idx += 2
            continue
        if token.startswith("--wait="):
            wait_seconds = _parse_wait_seconds(token.split("=", 1)[1])
            idx += 1
            continue
        positional.append(token)
        idx += 1
    if len(positional) != 1 or not positional[0]:
        raise ValueError("flock-hold requires exactly one lock file path")
    return wait_seconds, positional[0]


def _pid_is_alive(pid: object) -> bool:
    if type(pid) is not int or pid <= 0 or pid > MAX_POSIX_PID:
        return False
    try:
        os.kill(pid, 0)
        return True
    except (ProcessLookupError, OverflowError):
        return False
    except PermissionError:
        return True


def _reclaim_stale_lease(
    claim_lock_path: str,
    lease_path: str,
    expected_lease_id: str,
    expected_dev: int,
    expected_ino: int,
    now_ms: float,
    replacement_bytes: bytes,
) -> dict[str, str]:
    """Serialize stale lease reclamation under a persistent kernel flock(2) file."""
    if not math.isfinite(now_ms):
        raise ValueError("now_ms must be finite")
    if not replacement_bytes or len(replacement_bytes) > 8192:
        raise ValueError("replacement lease payload must be 1..8192 bytes")
    try:
        replacement_parsed = strict_json(replacement_bytes)
    except (UnicodeDecodeError, ValueError) as error:
        raise ValueError(f"replacement lease payload invalid: {error}") from error
    rep_ok, _, rep_err = _validate_lease_record(replacement_parsed)
    if not rep_ok:
        raise ValueError(f"replacement lease record invalid: {rep_err}")

    claim_obj = pathlib.Path(claim_lock_path)
    lease_obj = pathlib.Path(lease_path)
    if claim_obj.parent != lease_obj.parent:
        raise ValueError("claim lock and lease file must share parent directory")

    parent_fd = _open_parent_dir_fd(claim_obj.parent)
    try:
        claim_fd = _open_dir_persistent_flock(parent_fd, claim_obj.name, claim_lock_path)
        try:
            try:
                fcntl.flock(claim_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return {"status": "contention"}
            try:
                read_fd = os.open(
                    lease_obj.name,
                    os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0),
                    dir_fd=parent_fd,
                )
            except FileNotFoundError:
                return {"status": "contention"}
            except OSError as error:
                return {"status": "unsafe-lease", "detail": str(error)}
            try:
                info = os.fstat(read_fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > 8192:
                    return {"status": "unsafe-lease", "detail": f"lease file unsafe or oversized: {lease_path}"}
                if info.st_dev != expected_dev or info.st_ino != expected_ino:
                    return {"status": "contention"}
                chunks: list[bytes] = []
                total = 0
                while total <= 8192:
                    chunk = os.read(read_fd, 8193 - total)
                    if not chunk:
                        break
                    chunks.append(chunk)
                    total += len(chunk)
                if total > 8192:
                    return {"status": "unsafe-lease", "detail": f"lease file exceeded size limit: {lease_path}"}
                raw_bytes = b"".join(chunks)
            finally:
                os.close(read_fd)

            try:
                parsed = strict_json(raw_bytes)
            except (UnicodeDecodeError, ValueError):
                return {"status": "invalid-lease", "detail": f"lease JSON parse failed: {lease_path}"}
            valid, expires_ms, invalid_reason = _validate_lease_record(parsed)
            if not valid or expires_ms is None:
                return {"status": "invalid-lease", "detail": f"{invalid_reason}: {lease_path}"}
            if parsed["leaseId"] != expected_lease_id:
                return {"status": "contention"}

            alive = _pid_is_alive(parsed["pid"])
            expired = expires_ms <= now_ms
            if alive and not expired:
                return {"status": "contention"}

            tmp_name = f".{lease_obj.name}.{os.getpid()}.{time.time_ns()}.tmp"
            new_fd = os.open(
                tmp_name,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0),
                0o600,
                dir_fd=parent_fd,
            )
            try:
                view = memoryview(replacement_bytes)
                written = 0
                while written < len(view):
                    written += os.write(new_fd, view[written:])
                os.fsync(new_fd)
            except BaseException:
                os.close(new_fd)
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(tmp_name, dir_fd=parent_fd)
                raise
            os.close(new_fd)
            try:
                os.replace(tmp_name, lease_obj.name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
            except BaseException:
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(tmp_name, dir_fd=parent_fd)
                raise
            with contextlib.suppress(OSError):
                os.fsync(parent_fd)
            return {"status": "reclaimed"}
        finally:
            with contextlib.suppress(OSError):
                fcntl.flock(claim_fd, fcntl.LOCK_UN)
            os.close(claim_fd)
    finally:
        os.close(parent_fd)


def _release_lease(claim_lock_path: str, lease_path: str, expected_lease_id: str) -> dict[str, str]:
    """Serialize lease release under the same persistent kernel flock(2) file as reclaim."""
    claim_obj = pathlib.Path(claim_lock_path)
    lease_obj = pathlib.Path(lease_path)
    if claim_obj.parent != lease_obj.parent:
        raise ValueError("claim lock and lease file must share parent directory")
    if not expected_lease_id:
        raise ValueError("expected leaseId must be non-empty")
    parent_fd = _open_parent_dir_fd(claim_obj.parent)
    try:
        claim_fd = _open_dir_persistent_flock(parent_fd, claim_obj.name, claim_lock_path)
        try:
            deadline = time.monotonic() + 5.0
            while True:
                try:
                    fcntl.flock(claim_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        return {"status": "busy"}
                    time.sleep(min(0.01, remaining))
            try:
                read_fd = os.open(
                    lease_obj.name,
                    os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0),
                    dir_fd=parent_fd,
                )
            except FileNotFoundError:
                return {"status": "noop"}
            try:
                info = os.fstat(read_fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > 8192:
                    return {"status": "noop"}
                chunks: list[bytes] = []
                total = 0
                while total <= 8192:
                    chunk = os.read(read_fd, 8193 - total)
                    if not chunk:
                        break
                    chunks.append(chunk)
                    total += len(chunk)
                if total > 8192:
                    return {"status": "noop"}
                parsed = strict_json(b"".join(chunks))
            except (UnicodeDecodeError, ValueError, OSError):
                return {"status": "noop"}
            finally:
                os.close(read_fd)
            if not isinstance(parsed, dict) or parsed.get("leaseId") != expected_lease_id:
                return {"status": "noop"}
            try:
                os.unlink(lease_obj.name, dir_fd=parent_fd)
            except FileNotFoundError:
                return {"status": "noop"}
            with contextlib.suppress(OSError):
                os.fsync(parent_fd)
            return {"status": "released"}
        finally:
            with contextlib.suppress(OSError):
                fcntl.flock(claim_fd, fcntl.LOCK_UN)
            os.close(claim_fd)
    finally:
        os.close(parent_fd)


def main() -> int:
    """CLI entry for cooperative profile locks, anchored file ops, strict JSON, and archives."""
    if sys.version_info < (3, 12):
        raise ValueError("Python >=3.12 required")
    action = sys.argv[1]
    if action == "flock-hold":
        wait_seconds, lock_file = _parse_flock_hold_args(sys.argv[2:])
        fd = _open_persistent_flock_file(lock_file)
        deadline = time.monotonic() + wait_seconds
        try:
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    remaining = deadline - time.monotonic()
                    if wait_seconds <= 0 or remaining <= 0:
                        print("BUSY", file=sys.stderr, flush=True)
                        return 11
                    time.sleep(min(0.025, remaining))
            print("LOCKED", flush=True)
            sys.stdin.read()
            return 0
        finally:
            with contextlib.suppress(OSError):
                fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
    if action == "release-lease":
        if len(sys.argv) != 5:
            raise ValueError("release-lease requires 3 arguments")
        claim_lock_path, lease_path, expected_lease_id = sys.argv[2:5]
        result = _release_lease(claim_lock_path, lease_path, expected_lease_id)
        print(json.dumps(result))
        return 0
    if action == "reclaim-stale-lease":
        if len(sys.argv) != 8:
            raise ValueError("reclaim-stale-lease requires 6 arguments")
        claim_lock_path, lease_path, expected_lease_id, expected_dev_s, expected_ino_s, now_ms_s = sys.argv[2:8]
        replacement_bytes = sys.stdin.buffer.read(8193)
        result = _reclaim_stale_lease(
            claim_lock_path=claim_lock_path,
            lease_path=lease_path,
            expected_lease_id=expected_lease_id,
            expected_dev=int(expected_dev_s),
            expected_ino=int(expected_ino_s),
            now_ms=float(now_ms_s),
            replacement_bytes=replacement_bytes,
        )
        print(json.dumps(result))
        return 0
    if action == "probe-locks":
        raw_profiles = sys.argv[2:]
        for raw_profile in raw_profiles:
            try:
                raw_info = os.lstat(raw_profile)
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(raw_info.st_mode) or not stat.S_ISDIR(raw_info.st_mode):
                raise ValueError(f"profile directory is unsafe or symlink: {raw_profile}")
            resolved = os.path.realpath(raw_profile)
            lock_path = pathlib.Path(resolved) / ".materialize.lock"
            try:
                info = os.lstat(lock_path)
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
                raise ValueError(f"materialize lock is unsafe or symlink: {lock_path}")
            fd = os.open(lock_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            try:
                opened = os.fstat(fd)
                if not stat.S_ISREG(opened.st_mode):
                    raise ValueError(f"materialize lock changed during probe: {lock_path}")
                try:
                    fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                except BlockingIOError:
                    print(json.dumps({
                        "busy": True,
                        "reason": "materialize-lock-active",
                        "lockPath": str(lock_path),
                        "detail": f"共享 Dev 正在执行同步事务（锁文件 {lock_path}）",
                    }))
                    return 0
                else:
                    fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)
        print(json.dumps({"busy": False}))
        return 0
    if action == "check-locks":
        wait_seconds, raw_profiles = _parse_lock_cli_args(sys.argv[2:])
        inherited = json.loads(os.environ.get("OMNIMUX_PROFILE_LOCKS", "{}"))
        profiles = [os.path.realpath(p) for p in raw_profiles]
        ArchiveGuard._assert_upgrade_locks_clear(profiles, wait_seconds)
        if any(profile not in inherited for profile in profiles):
            return 10
        for profile in profiles:
            root = safe_path(profile)
            fd = int(inherited[profile])
            info = os.fstat(fd)
            lock = (root / ".materialize.lock").lstat()
            if stat.S_ISLNK(lock.st_mode) or not stat.S_ISREG(lock.st_mode) or not stat.S_ISREG(info.st_mode):
                raise ValueError("inherited lock file is unsafe or symlink")
            if (info.st_dev, info.st_ino) != (lock.st_dev, lock.st_ino):
                raise ValueError("inherited lock inode mismatch")
            probe = os.open(root / ".materialize.lock", os.O_RDWR | os.O_NOFOLLOW)
            try:
                try:
                    fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    pass
                else:
                    raise ValueError("inherited FD does not hold lock")
            finally:
                os.close(probe)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return 0
    if action == "lock":
        split = sys.argv.index("--")
        wait_seconds, raw_profiles = _parse_lock_cli_args(sys.argv[2:split])
        return ArchiveGuard.withProfileLocks(raw_profiles, sys.argv[split + 1:], wait_seconds=wait_seconds)
    request = strict_json(sys.stdin.buffer.read(2 << 20))
    if action == "check-sync-source":
        print(json.dumps(_check_sync_source(request)))
        return 0
    if action == "record-sync-source":
        print(json.dumps(_record_sync_source(request)))
        return 0
    if action == "json":
        print(json.dumps(strict_json(pathlib.Path(request["path"]).read_bytes())))
        return 0
    if action == "prepareFiles":
        print(json.dumps(prepare_files(request)))
        return 0
    guard = ArchiveGuard()
    manifest = guard.freeze(request, request.get('destination') if action == 'freeze' else None)
    if action == "extract":
        manifest = guard.extractVerified(request["destination"])
    elif action not in ('inspect', 'freeze'):
        raise ValueError("unknown archive action")
    print(json.dumps(manifest, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, tarfile.TarError, EOFError, KeyError, TypeError) as error:
        action = sys.argv[1] if len(sys.argv) > 1 else ''
        print(json.dumps({'error': str(error), 'phase': action, 'code': 3}), file=sys.stderr)
        sys.exit(3)
