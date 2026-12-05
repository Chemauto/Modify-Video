# -*- coding: utf-8 -*-
"""Modify Video —— 本地视频剪辑工具（FFmpeg 后端）"""
import base64
import json
import os
import platform as platform_mod
import re
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import urllib.request
import webbrowser
import zipfile

from flask import Flask, jsonify, request, send_file, send_from_directory

# PyInstaller 打包后 __file__ 指向临时解包目录，可写数据须放在 EXE 旁边；
# deb 等系统级安装时 BASE_DIR 只读，数据目录回退到 XDG 数据目录
if getattr(sys, "frozen", False):
    BASE_DIR = os.path.dirname(os.path.abspath(sys.executable))
    STATIC_DIR = os.path.join(getattr(sys, "_MEIPASS", BASE_DIR), "static")
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    STATIC_DIR = os.path.join(BASE_DIR, "static")


def _data_dir():
    if os.access(BASE_DIR, os.W_OK):
        return BASE_DIR
    root = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    path = os.path.join(root, "modify-video")
    os.makedirs(path, exist_ok=True)
    return path


DATA_DIR = _data_dir()
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
BIN_DIR = os.path.join(DATA_DIR, "bin")
os.makedirs(UPLOAD_DIR, exist_ok=True)

VIDEO_EXTS = {
    ".mp4", ".m4v", ".webm", ".mov", ".mkv", ".avi", ".flv",
    ".ts", ".wmv", ".mpg", ".mpeg", ".3gp", ".gif",
}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
MEDIA_EXTS = VIDEO_EXTS | IMAGE_EXTS
EXPORT_FORMATS = {"mp4", "webm", "gif", "mkv", "avi", "mov"}

MIMETYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
    ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
    ".gif": "image/gif", ".flv": "video/x-flv", ".ts": "video/mp2t",
    ".wmv": "video/x-ms-wmv", ".mpg": "video/mpeg", ".mpeg": "video/mpeg",
    ".3gp": "video/3gpp",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".bmp": "image/bmp",
}

# 输出格式 -> ffprobe format_name 的成员，用于判断能否流复制（免转码快速导出）
CONTAINER_KEYS = {
    "mp4": {"mp4", "m4a", "m4v", "3gp", "3g2", "mj2"},
    "mov": {"mov", "mp4", "m4a", "3gp", "3g2", "mj2"},
    "webm": {"webm"},
    "mkv": {"matroska"},
    "avi": {"avi"},
    "gif": {"gif"},
}


# FFmpeg 自动下载：优先使用本项目 Releases 中的资源包，失败时回退到官方上游构建
APP_VERSION = "1.0.9"
RELEASE_BASE = "https://github.com/Chemauto/Modify-Video/releases/download/v1.0.1/"
REPO_API_LATEST = "https://api.github.com/repos/Chemauto/Modify-Video/releases/latest"
DOWNLOAD_URL_PREFIX = "https://github.com/Chemauto/Modify-Video/releases/download/"
PLATFORM_ASSETS = {
    ("windows", "amd64"): ("ffmpeg-win64.zip",
                           "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"),
    ("linux", "amd64"): ("ffmpeg-linux64.tar.xz",
                         "https://www.johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"),
}


def find_tool(name):
    found = shutil.which(name)
    if found:
        return found
    exe = name + (".exe" if os.name == "nt" else "")
    local = os.path.join(BIN_DIR, exe)
    return local if os.path.isfile(local) else None


FFMPEG = find_tool("ffmpeg")
FFPROBE = find_tool("ffprobe")
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def platform_key():
    system = sys.platform
    machine = (platform_mod.machine() or "").lower()
    if system.startswith("win") and machine in ("amd64", "x86_64"):
        return ("windows", "amd64")
    if system.startswith("linux") and machine in ("amd64", "x86_64"):
        return ("linux", "amd64")
    return None


def download_with_progress(url, dest):
    print(f"正在下载 FFmpeg：{url}")
    req = urllib.request.Request(url, headers={"User-Agent": "ModifyVideo/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        done = 0
        while True:
            chunk = r.read(256 * 1024)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total:
                print(f"\r下载进度 {done * 100 // total}% ({done // 1048576}/{total // 1048576} MB)", end="", flush=True)
    print()


def extract_tools(archive, dest_dir):
    """从 zip / tar 包中提取 ffmpeg 与 ffprobe 到 dest_dir，兼容包内任意层级"""
    names = {"ffmpeg", "ffprobe"}
    suffix = ".exe" if os.name == "nt" else ""
    found = {}
    with open(archive, "rb") as f:
        is_zip = f.read(2) == b"PK"
    opener = zipfile.ZipFile(archive) if is_zip else tarfile.open(archive)
    with opener:
        members = (opener.infolist() if hasattr(opener, "infolist") else opener.getmembers())
        for m in members:
            base = os.path.basename(m.filename if hasattr(m, "filename") else m.name)
            stem, ext = os.path.splitext(base)
            if stem in names and ext.lower() in ("", ".exe") and stem not in found:
                is_file = m.file_size > 0 if hasattr(m, "file_size") else m.isfile()
                if not is_file:
                    continue
                target = os.path.join(dest_dir, stem + suffix)
                if is_zip:
                    src = opener.open(m)
                else:
                    src = opener.extractfile(m)
                with src, open(target, "wb") as out:
                    shutil.copyfileobj(src, out)
                if suffix == "":
                    os.chmod(target, 0o755)
                found[stem] = target
    return found


def ensure_tools():
    """定位 ffmpeg/ffprobe；缺失时从 Releases 下载到 bin/ 目录"""
    global FFMPEG, FFPROBE
    FFMPEG, FFPROBE = find_tool("ffmpeg"), find_tool("ffprobe")
    if FFMPEG and FFPROBE:
        return True
    key = platform_key()
    if key is None:
        print(f"[X] 暂不支持的平台：{sys.platform} / {platform_mod.machine()}")
        return False
    asset, upstream = PLATFORM_ASSETS[key]
    os.makedirs(BIN_DIR, exist_ok=True)
    tmp = os.path.join(BIN_DIR, "_ffmpeg_download.tmp")
    for url in (RELEASE_BASE + asset, upstream):
        try:
            download_with_progress(url, tmp)
            found = extract_tools(tmp, BIN_DIR)
            if os.path.exists(tmp):
                os.remove(tmp)
            if "ffmpeg" in found and "ffprobe" in found:
                FFMPEG, FFPROBE = find_tool("ffmpeg"), find_tool("ffprobe")
                if FFMPEG and FFPROBE:
                    return True
        except Exception as e:
            print(f"下载失败：{e}")
    return False

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 ** 3
try:
    app.json.ensure_ascii = False
except Exception:
    app.config["JSON_AS_ASCII"] = False

job = {"running": False, "progress": 0.0, "message": "", "output": "", "error": "", "cancel": False, "proc": None}
job_lock = threading.Lock()
last_dir = {"path": os.path.expanduser("~")}

_encoder_cache = {}


def has_encoder(name):
    if name not in _encoder_cache:
        r = subprocess.run([FFMPEG, "-hide_banner", "-encoders"], capture_output=True,
                           encoding="utf-8", errors="replace", creationflags=CREATE_NO_WINDOW)
        _encoder_cache[name] = name in (r.stdout or "")
    return _encoder_cache[name]


def probe(path):
    cmd = [FFPROBE, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path]
    r = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace",
                       creationflags=CREATE_NO_WINDOW)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or "ffprobe 解析失败").strip()[-300:])
    data = json.loads(r.stdout)
    fmt = data.get("format", {})
    width = height = 0
    has_audio = False
    vstream = astream = None
    for s in data.get("streams", []):
        if s.get("codec_type") == "video" and vstream is None:
            vstream = s
            width = s.get("width") or 0
            height = s.get("height") or 0
        elif s.get("codec_type") == "audio" and astream is None:
            astream = s
            has_audio = True
    return {
        "path": path,
        "name": os.path.basename(path),
        "dir": os.path.dirname(path),
        "size": os.path.getsize(path),
        "duration": float(fmt.get("duration") or 0),
        "width": width,
        "height": height,
        "hasAudio": has_audio,
        "formatName": fmt.get("format_name", ""),
        "codecVideo": (vstream or {}).get("codec_name"),
        "fpsStr": (vstream or {}).get("avg_frame_rate", ""),
        "audioCodec": (astream or {}).get("codec_name"),
        "audioSampleRate": (astream or {}).get("sample_rate"),
    }


def make_thumb(path, duration):
    """抽取 12 帧拼成胶片条，返回 data URL；失败返回 None"""
    if not duration:
        return None
    n = 12
    fd, tmp = tempfile.mkstemp(suffix=".jpg")
    os.close(fd)
    try:
        cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", path,
               "-vf", f"fps={n}/{duration:.3f},scale=160:-2,tile={n}x1",
               "-frames:v", "1", "-q:v", "5", tmp]
        subprocess.run(cmd, capture_output=True, creationflags=CREATE_NO_WINDOW, timeout=60)
        if os.path.isfile(tmp) and os.path.getsize(tmp) > 0:
            with open(tmp, "rb") as f:
                return "data:image/jpeg;base64," + base64.b64encode(f.read()).decode()
    except Exception:
        pass
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
    return None


def media_info(path, with_thumb=False):
    if not path or not os.path.isfile(path):
        return None
    if os.path.splitext(path)[1].lower() not in MEDIA_EXTS:
        return None
    try:
        info = probe(path)
    except Exception:
        return None
    info["kind"] = "image" if os.path.splitext(path)[1].lower() in IMAGE_EXTS else "video"
    if with_thumb:
        info["thumb"] = make_thumb(path, info["duration"])
    return info


def atempo_chain(speed):
    """atempo 单级只支持 0.5~2.0，超出范围时级联多级"""
    parts = []
    x = float(speed)
    while x > 2.0:
        parts.append(2.0)
        x /= 2.0
    while x < 0.5:
        parts.append(0.5)
        x *= 2.0
    parts.append(round(x, 4))
    return ",".join(f"atempo={p:g}" for p in parts)


def video_codec_args(fmt):
    if fmt in ("mp4", "mov", "mkv"):
        args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"]
        if fmt == "mp4":
            args += ["-movflags", "+faststart"]
        return args
    if fmt == "webm":
        audio = "libopus" if has_encoder("libopus") else "libvorbis"
        return ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0",
                "-deadline", "good", "-cpu-used", "4", "-c:a", audio, "-b:a", "128k"]
    if fmt == "avi":
        audio = "libmp3lame" if has_encoder("libmp3lame") else "aac"
        return ["-c:v", "mpeg4", "-qscale:v", "5", "-c:a", audio, "-b:a", "160k"]
    return []


UNSHARP_FILTERS = {
    "light": "unsharp=5:5:0.6:5:5:0.0",
    "strong": "unsharp=5:5:1.3:5:5:0.0",
}


def sanitize_name(name):
    """清理用户自定义输出文件名：去除非法字符，留空返回 None"""
    name = re.sub(r'[\\/:*?"<>|]', "", (name or "").strip())
    name = re.sub(r"\s+", " ", name).strip()
    return name[:60] or None


def unique_output_path(src, fmt, tag="edited", stem_override=None):
    directory = os.path.dirname(src)
    stem = stem_override or (os.path.splitext(os.path.basename(src))[0] + f"_{tag}")
    candidate = os.path.join(directory, f"{stem}.{fmt}")
    n = 2
    while os.path.exists(candidate):
        candidate = os.path.join(directory, f"{stem}_{n}.{fmt}")
        n += 1
    return candidate


def build_command(cfg):
    src, fmt, out = cfg["path"], cfg["format"], cfg["output"]
    start, speed, mute = cfg["start"], cfg["speed"], cfg["mute"]
    end = cfg.get("end")

    # -ss/-t 必须位于 -i 之前（输入端裁剪）；FFmpeg 7+ 输出端 -t 会在滤镜前截断，
    # 导致 setpts 变速后时长不正确
    cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1"]
    if start > 0:
        cmd += ["-ss", f"{start:.3f}"]
    if end is not None:
        cmd += ["-t", f"{max(0.05, end - start):.3f}"]
    cmd += ["-i", src]

    if fmt == "gif":
        fps = max(1, int(cfg.get("gifFps") or 12))
        width = int(cfg.get("gifWidth") or 0)
        chain = []
        enhance = UNSHARP_FILTERS.get(cfg.get("enhance"))
        if enhance:
            chain.append(enhance)
        if speed != 1:
            chain.append(f"setpts=PTS/{speed:g}")
        chain.append(f"fps={fps}")
        if width > 0:
            chain.append(f"scale={width}:-2:flags=lanczos")
        fc = f"[0:v]{','.join(chain)},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"
        cmd += ["-filter_complex", fc, "-an", out]
        return cmd

    src_keys = set((cfg.get("srcFormat") or "").split(","))
    same_container = bool(CONTAINER_KEYS.get(fmt, set()) & src_keys)
    enhance = UNSHARP_FILTERS.get(cfg.get("enhance"))
    if speed == 1 and not mute and same_container and not enhance:
        if end is not None:
            cmd += ["-t", f"{max(0.05, end - start):.3f}"]
        cmd += ["-c", "copy", out]
        return cmd

    vf, af = [], []
    if speed != 1:
        vf.append(f"setpts=PTS/{speed:g}")
        af.append(atempo_chain(speed))
    if enhance:
        vf.append(enhance)
    if vf:
        cmd += ["-vf", ",".join(vf)]
    if mute:
        cmd += ["-an"]
    elif af:
        cmd += ["-af", ",".join(af)]
    cmd += video_codec_args(fmt) + [out]
    return cmd


def run_export(cfg):
    proc = None
    try:
        cmd = cfg.get("command") or build_command(cfg)
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="replace",
                                creationflags=CREATE_NO_WINDOW)
        with job_lock:
            job["proc"] = proc
        total = max(0.01, cfg["total"])
        for line in proc.stdout:
            line = line.strip()
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                try:
                    us = float(line.split("=", 1)[1])
                except ValueError:
                    continue
                with job_lock:
                    job["progress"] = min(99.0, us / 1e6 / total * 100.0)
        err = (proc.stderr.read() or "").strip()
        code = proc.wait()
        with job_lock:
            job["proc"] = None
            job["running"] = False
            if job["cancel"]:
                job["message"] = "已取消"
            elif code == 0 and os.path.isfile(cfg["output"]):
                job["progress"] = 100.0
                job["message"] = "完成"
                job["output"] = cfg["output"]
            else:
                job["error"] = (err.splitlines()[-1][:400] if err else f"ffmpeg 退出码 {code}")
    except Exception as e:
        with job_lock:
            job.update(running=False, proc=None, error=str(e))


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/env")
def api_env():
    ok = bool(FFMPEG and os.path.isfile(FFMPEG))
    version = ""
    if ok:
        r = subprocess.run([FFMPEG, "-version"], capture_output=True, encoding="utf-8",
                           errors="replace", creationflags=CREATE_NO_WINDOW)
        version = (r.stdout or "").splitlines()[0] if r.stdout else ""
    return jsonify({"ffmpeg": ok, "version": version})


@app.post("/api/load")
def api_load():
    body = request.get_json(silent=True) or {}
    path = maybe_wsl_path((body.get("path") or "").strip().strip('"'))
    info = media_info(path, with_thumb=True)
    if not info:
        return jsonify({"error": "文件不存在或格式不支持"}), 400
    last_dir["path"] = info["dir"]
    return jsonify({"path": path, "info": info})


@app.post("/api/upload")
def api_upload():
    f = request.files.get("file")
    if not f or not f.filename:
        return jsonify({"error": "未收到文件"}), 400
    name = os.path.basename(f.filename.replace("\\", "/"))
    stem, ext = os.path.splitext(name)
    stem = re.sub(r'[\\/:*?"<>|]', "_", stem) or "video"
    ext = ext.lower()
    if ext not in MEDIA_EXTS:
        return jsonify({"error": f"不支持的格式：{ext or '未知'}"}), 400
    dest = os.path.join(UPLOAD_DIR, stem + ext)
    n = 2
    while os.path.exists(dest):
        dest = os.path.join(UPLOAD_DIR, f"{stem}_{n}{ext}")
        n += 1
    f.save(dest)
    try:
        info = probe(dest)
        info["thumb"] = make_thumb(dest, info["duration"])
        info["kind"] = "image" if ext in IMAGE_EXTS else "video"
    except Exception as e:
        try:
            os.remove(dest)
        except OSError:
            pass
        return jsonify({"error": f"无法解析该文件：{e}"}), 400
    return jsonify({"path": dest, "info": info})


@app.get("/media")
def media():
    path = request.args.get("path", "")
    ext = os.path.splitext(path)[1].lower()
    if not os.path.isfile(path) or ext not in MEDIA_EXTS:
        return "not found", 404
    resp = send_file(path, mimetype=MIMETYPES.get(ext, "application/octet-stream"), conditional=True)
    resp.headers["Accept-Ranges"] = "bytes"
    return resp


@app.post("/api/export")
def api_export():
    with job_lock:
        if job["running"]:
            return jsonify({"error": "已有导出任务正在进行，请先等待完成或取消"}), 409
    body = request.get_json(silent=True) or {}
    path = (body.get("path") or "").strip()
    info = media_info(path)
    if not info:
        return jsonify({"error": "源文件无效"}), 400
    fmt = body.get("format") or "mp4"
    if fmt not in EXPORT_FORMATS:
        return jsonify({"error": f"不支持的输出格式：{fmt}"}), 400
    try:
        start = max(0.0, float(body.get("start") or 0))
        speed = float(body.get("speed") or 1)
        end = body.get("end")
        end = None if end in (None, "") else float(end)
    except (TypeError, ValueError):
        return jsonify({"error": "参数错误"}), 400
    if speed <= 0:
        return jsonify({"error": "速度必须大于 0"}), 400
    duration = info["duration"] or 0
    if duration and end is not None:
        end = min(end, duration)
    if end is not None and end - start < 0.05:
        return jsonify({"error": "所选时间范围太短"}), 400

    total_span = (end - start) if end is not None else max(0.05, duration - start)
    cfg = {
        "path": path, "start": start, "end": end, "speed": speed, "format": fmt,
        "mute": bool(body.get("mute")),
        "gifFps": body.get("gifFps"), "gifWidth": body.get("gifWidth"),
        "srcFormat": info["formatName"],
        "enhance": body.get("enhance") or "",
        "output": unique_output_path(path, fmt, stem_override=sanitize_name(body.get("outputName"))),
        "total": max(0.01, total_span / speed),
    }
    with job_lock:
        job.update(running=True, progress=0.0, message="正在处理…", output="", error="", cancel=False)
    threading.Thread(target=run_export, args=(cfg,), daemon=True).start()
    return jsonify({"ok": True, "output": cfg["output"]})


STRENGTH_CRF = {"light": 18, "balanced": 23, "strong": 28, "extreme": 33}
STRENGTH_VPX = {"light": 20, "balanced": 31, "strong": 38, "extreme": 45}


def build_compress_command(cfg):
    src, out = cfg["path"], cfg["output"]
    cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-nostats",
           "-progress", "pipe:1", "-i", src]
    if cfg["media_kind"] == "video":
        vf = []
        target = int(cfg.get("res") or 0)
        if target and cfg.get("height", 0) > target:
            vf.append(f"scale=-2:{target}")
        enhance = UNSHARP_FILTERS.get(cfg.get("enhance"))
        if enhance:
            vf.append(enhance)
        if cfg["format"] == "webm":
            cmd += ["-c:v", "libvpx-vp9", "-crf", str(STRENGTH_VPX.get(cfg.get("strength"), 31)),
                    "-b:v", "0", "-deadline", "good", "-cpu-used", "4",
                    "-c:a", "libopus" if has_encoder("libopus") else "libvorbis", "-b:a", "96k"]
        else:
            cmd += ["-c:v", "libx264", "-preset", "veryfast",
                    "-crf", str(STRENGTH_CRF.get(cfg.get("strength"), 23)),
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "128k" if cfg.get("strength") in ("light", "balanced") else "96k",
                    "-movflags", "+faststart"]
        if vf:
            cmd += ["-vf", ",".join(vf)]
        cmd += [out]
        return cmd
    # 图片
    vf = []
    w = int(cfg.get("imgWidth") or 0)
    if w > 0:
        vf.append(f"scale='min(iw,{w})':-2:flags=lanczos")
    enhance = UNSHARP_FILTERS.get(cfg.get("enhance"))
    if enhance:
        vf.append(enhance)
    if vf:
        cmd += ["-vf", ",".join(vf)]
    if cfg["format"] == "jpg":
        q = max(10, min(100, int(cfg.get("imgQuality") or 80)))
        qv = max(2, min(31, round((101 - q) / 3.3)))
        cmd += ["-c:v", "mjpeg", "-q:v", str(qv), "-pix_fmt", "yuvj420p"]
    elif cfg["format"] == "webp":
        cmd += ["-c:v", "libwebp", "-quality", str(max(10, min(100, int(cfg.get("imgQuality") or 80))))]
    else:
        cmd += ["-compression_level", "9"]
    cmd += [out]
    return cmd


@app.post("/api/compress")
def api_compress():
    with job_lock:
        if job["running"]:
            return jsonify({"error": "已有任务正在进行，请先等待完成或取消"}), 409
    body = request.get_json(silent=True) or {}
    path = (body.get("path") or "").strip()
    info = media_info(path)
    if not info:
        return jsonify({"error": "源文件无效"}), 400
    kind = info["kind"]
    fmt = body.get("fmt") or {"video": "mp4", "image": "jpg"}[kind]
    if kind == "video" and fmt not in ("mp4", "webm"):
        return jsonify({"error": f"不支持的输出格式：{fmt}"}), 400
    if kind == "image" and fmt not in ("jpg", "webp", "png"):
        return jsonify({"error": f"不支持的输出格式：{fmt}"}), 400
    if fmt == "webm" and not has_encoder("libvpx-vp9"):
        return jsonify({"error": "当前 FFmpeg 缺少 VP9 编码器，请选择 MP4"}), 400
    if fmt == "webp" and not has_encoder("libwebp"):
        return jsonify({"error": "当前 FFmpeg 缺少 WebP 编码器，请选择 JPG"}), 400
    cfg = {
        "path": path,
        "output": unique_output_path(path, fmt, tag="compressed",
                                     stem_override=sanitize_name(body.get("outputName"))),
        "kind": "compress",
        "media_kind": kind,
        "format": fmt,
        "enhance": body.get("enhance") or "",
        "verb": "正在压缩…",
        "total": max(0.01, info["duration"] or 1),
    }
    if kind == "video":
        cfg["strength"] = body.get("strength") or "balanced"
        cfg["res"] = int(body.get("res") or 0)
        cfg["height"] = info["height"] or 0
    else:
        cfg["imgQuality"] = int(body.get("imgQuality") or 80)
        cfg["imgWidth"] = int(body.get("imgWidth") or 0)
    try:
        cfg["command"] = build_compress_command(cfg)
    except Exception as e:
        return jsonify({"error": str(e)}), 400
    with job_lock:
        job.update(running=True, progress=0.0, message=cfg["verb"], output="", error="", cancel=False)
    threading.Thread(target=run_export, args=(cfg,), daemon=True).start()
    return jsonify({"ok": True, "output": cfg["output"]})


def write_concat_list(paths):
    fd, list_path = tempfile.mkstemp(suffix=".txt", prefix="mvconcat_")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        for p in paths:
            f.write("file '" + p.replace("\\", "/").replace("'", "'\\''") + "'\n")
    return list_path


def build_merge_command(items, fmt, out):
    """items: [{path, info, start, end}]。全部完整且规格一致时无损拼接；
    有裁剪或规格不同时，统一为第一个视频的分辨率 / 帧率后重编码拼接"""
    n = len(items)
    total = sum(i["end"] - i["start"] for i in items)
    first = items[0]["info"]
    w = first["width"] or 1280
    h = first["height"] or 720
    W, H = w - w % 2, h - h % 2
    fps_str = first.get("fpsStr") or "30"

    sig = set()
    trimmed = False
    for it in items:
        inf = it["info"]
        sig.add((inf.get("codecVideo"), inf["width"], inf["height"], inf.get("fpsStr"),
                 inf.get("audioCodec"), inf.get("audioSampleRate")))
        if it["start"] > 0.01 or it["end"] < inf["duration"] - 0.01:
            trimmed = True
    paths = [it["path"] for it in items]
    list_path = write_concat_list(paths)

    if len(sig) == 1 and not trimmed:
        cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-nostats",
               "-progress", "pipe:1",
               "-f", "concat", "-safe", "0", "-i", list_path]
        if fmt == "webm":
            cmd += ["-c", "copy"]
        else:
            cmd += ["-c", "copy", "-movflags", "+faststart"]
        cmd += [out]
        return cmd, list_path

    cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-nostats",
           "-progress", "pipe:1"]
    silence_idx = n
    has_audios = [it["info"]["hasAudio"] for it in items]
    for it in items:
        if it["start"] > 0.01:
            cmd += ["-ss", f"{it['start']:.3f}"]
        if it["end"] < it["info"]["duration"] - 0.01:
            cmd += ["-t", f"{it['end'] - it['start']:.3f}"]
        cmd += ["-i", it["path"]]
    if not all(has_audios):
        cmd += ["-f", "lavfi", "-t", f"{max(0.1, total):.3f}",
                "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]
    parts = []
    for idx, it in enumerate(items):
        inf = it["info"]
        parts.append(f"[{idx}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,"
                     f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps_str}[v{idx}]")
        if inf["hasAudio"]:
            parts.append(f"[{idx}:a]aresample=44100,"
                         f"aformat=sample_rates=44100:channel_layouts=stereo[a{idx}]")
        else:
            seg_start = sum(items[j]["end"] - items[j]["start"] for j in range(idx))
            seg_end = seg_start + (it["end"] - it["start"])
            parts.append(f"[{silence_idx}:a]atrim=start={seg_start:.3f}:end={seg_end:.3f},"
                         f"asetpts=PTS-STARTPTS[a{idx}]")
    labels = "".join(f"[v{i}][a{i}]" for i in range(n))
    parts.append(f"{labels}concat=n={n}:v=1:a=1[v][a]")
    cmd += ["-filter_complex", ";".join(parts), "-map", "[v]", "-map", "[a]"]
    if fmt == "webm":
        cmd += ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0",
                "-deadline", "good", "-cpu-used", "4",
                "-c:a", "libopus" if has_encoder("libopus") else "libvorbis", "-b:a", "128k"]
    else:
        cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
                "-movflags", "+faststart"]
    cmd += [out]
    return cmd, list_path


@app.post("/api/merge")
def api_merge():
    with job_lock:
        if job["running"]:
            return jsonify({"error": "已有任务正在进行，请先等待完成或取消"}), 409
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if len(items) < 2:
        return jsonify({"error": "请至少添加两个视频"}), 400
    parsed = []
    for it in items:
        p = (it.get("path") or "").strip()
        info = media_info(p)
        if not info or info["kind"] != "video" or not info["duration"]:
            return jsonify({"error": f"无效或不支持的视频：{os.path.basename(p)}"}), 400
        try:
            start = max(0.0, float(it.get("start") or 0))
            end = float(it.get("end")) if it.get("end") not in (None, "") else info["duration"]
        except (TypeError, ValueError):
            return jsonify({"error": "裁剪参数错误"}), 400
        end = min(end, info["duration"])
        if end - start < 0.1:
            return jsonify({"error": f"片段保留时长太短：{info['name']}"}), 400
        parsed.append({"path": p, "info": info, "start": start, "end": end})
    fmt = body.get("fmt") or "mp4"
    if fmt not in ("mp4", "webm"):
        return jsonify({"error": f"不支持的输出格式：{fmt}"}), 400

    out = unique_output_path(parsed[0]["path"], fmt, tag="merged",
                             stem_override=sanitize_name(body.get("outputName")))
    try:
        cmd, list_path = build_merge_command(parsed, fmt, out)
    except Exception as e:
        return jsonify({"error": str(e)}), 400
    cfg = {
        "path": parsed[0]["path"],
        "output": out,
        "kind": "merge",
        "format": fmt,
        "command": cmd,
        "concatList": list_path,
        "verb": "正在合并…",
        "total": max(0.01, sum(i["end"] - i["start"] for i in parsed)),
    }
    with job_lock:
        job.update(running=True, progress=0.0, message=cfg["verb"], output="", error="", cancel=False)
    threading.Thread(target=run_export, args=(cfg,), daemon=True).start()
    return jsonify({"ok": True, "output": out})


@app.get("/api/status")
def api_status():
    with job_lock:
        return jsonify({
            "running": job["running"],
            "progress": round(job["progress"], 1),
            "message": job["message"],
            "output": job["output"],
            "error": job["error"],
        })


@app.post("/api/cancel")
def api_cancel():
    with job_lock:
        job["cancel"] = True
        proc = job.get("proc")
    if proc:
        try:
            proc.terminate()
        except Exception:
            pass
    return jsonify({"ok": True})


def is_wsl():
    try:
        with open("/proc/version", "r", encoding="utf-8", errors="ignore") as f:
            return "microsoft" in f.read().lower()
    except OSError:
        return False


def maybe_wsl_path(path):
    r"""WSL 中粘贴的 Windows 路径（X:\...）自动转换为 /mnt/x/..."""
    if not is_wsl():
        return path
    m = re.match(r"^([A-Za-z]):[\\/](.*)$", path.strip())
    if m:
        drive = m.group(1).lower()
        rest = m.group(2).replace("\\", "/")
        return f"/mnt/{drive}/{rest}"
    return path


MEDIA_FILEFILTER = "媒体文件|*.mp4 *.m4v *.webm *.mov *.mkv *.avi *.flv *.ts *.wmv *.mpg *.mpeg *.3gp *.gif *.jpg *.jpeg *.png *.webp *.bmp"


def _pick_tkinter(multiple=False):
    try:
        import tkinter as tk
        from tkinter import filedialog
    except ImportError:
        return "unavailable", None
    try:
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        if multiple:
            paths = filedialog.askopenfilenames(
                title="选择多个视频（合并模式）",
                initialdir=last_dir["path"],
                filetypes=[("视频文件", "*.mp4 *.m4v *.webm *.mov *.mkv *.avi *.flv *.ts *.wmv *.mpg *.mpeg *.3gp"),
                           ("所有文件", "*.*")],
            )
            root.destroy()
            return ("ok", list(paths)) if paths else ("cancel", None)
        path = filedialog.askopenfilename(
            title="选择媒体文件",
            initialdir=last_dir["path"],
            filetypes=[("媒体文件", "*.mp4 *.m4v *.webm *.mov *.mkv *.avi *.flv *.ts *.wmv *.mpg *.mpeg *.3gp *.gif *.jpg *.jpeg *.png *.webp *.bmp"),
                       ("视频文件", "*.mp4 *.m4v *.webm *.mov *.mkv *.avi *.flv *.ts *.wmv *.mpg *.mpeg *.3gp"),
                       ("图片文件", "*.jpg *.jpeg *.png *.webp *.bmp"),
                       ("所有文件", "*.*")],
        )
        root.destroy()
    except Exception:
        return "unavailable", None
    return ("ok", path) if path else ("cancel", None)


def _pick_zenity(multiple=False):
    exe = shutil.which("zenity")
    if not exe:
        return "unavailable", None
    try:
        cmd = [exe, "--file-selection", "--title=选择媒体文件",
               f"--file-filter={MEDIA_FILEFILTER}", "--file-filter=所有文件|*"]
        if multiple:
            cmd += ["--multiple", "--separator=" + chr(10)]
        r = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace",
                           creationflags=CREATE_NO_WINDOW, timeout=180)
    except Exception:
        return "unavailable", None
    out = (r.stdout or "").strip()
    if multiple:
        paths = [x.strip() for x in out.splitlines() if x.strip()]
        return ("ok", paths) if paths else ("cancel", None)
    return ("ok", out) if out else ("cancel", None)


def _pick_kdialog(multiple=False):
    exe = shutil.which("kdialog")
    if not exe:
        return "unavailable", None
    try:
        r = subprocess.run(
            [exe, "--getopenfilename", os.path.expanduser("~"),
             "*.mp4 *.m4v *.webm *.mov *.mkv *.avi *.flv *.ts *.wmv *.mpg *.mpeg *.3gp *.gif"],
            capture_output=True, encoding="utf-8", errors="replace",
            creationflags=CREATE_NO_WINDOW, timeout=180)
    except Exception:
        return "unavailable", None
    path = (r.stdout or "").strip()
    return ("ok", path) if path else ("cancel", None)


@app.post("/api/pick")
def api_pick():
    body = request.get_json(silent=True) or {}
    multiple = bool(body.get("multiple"))
    pickers = [(p, p.__defaults__ or (None,)) for p in (_pick_tkinter, _pick_zenity, _pick_kdialog)]
    for picker, defaults in pickers:
        status, path = picker(multiple)
        if status == "ok":
            if multiple:
                return jsonify({"paths": path})
            info = media_info(path, with_thumb=True)
            if not info:
                return jsonify({"error": "请选择支持的媒体文件"}), 400
            last_dir["path"] = info["dir"]
            return jsonify({"path": path, "info": info})
        if status == "cancel":
            return jsonify({"path": None, "paths": []})
    return jsonify({"error": "系统缺少文件选择组件（python3-tk / zenity / kdialog）。"
                             "可安装 python3-tk，或直接把文件拖进窗口 / 粘贴完整路径"}), 500


def open_ui(url):
    ok = False
    try:
        ok = webbrowser.open(url)
    except Exception:
        ok = False
    if not ok and is_wsl() and shutil.which("cmd.exe"):
        try:
            subprocess.Popen(["cmd.exe", "/c", "start", "", url],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass


# ---------- 检查更新 ----------
def parse_ver(tag):
    m = re.match(r"v?(\d+)\.(\d+)\.(\d+)", tag or "")
    return tuple(int(x) for x in m.groups()) if m else None


def update_mode():
    if getattr(sys, "frozen", False):
        return "exe"
    if os.path.isdir(os.path.join(BASE_DIR, ".git")):
        return "source"
    return "system"


def query_latest_release():
    """查询 GitHub 最新版本；API 限流时回退到 releases/latest 重定向解析"""
    try:
        req = urllib.request.Request(REPO_API_LATEST, headers={
            "User-Agent": "ModifyVideo/" + APP_VERSION,
            "Accept": "application/vnd.github+json",
        })
        with urllib.request.urlopen(req, timeout=10) as r:
            data = json.loads(r.read().decode("utf-8"))
        tag = data.get("tag_name", "")
        notes = data.get("body", "")
        page_url = data.get("html_url", "")
        assets = [{"name": a.get("name", ""), "url": a.get("browser_download_url", ""), "size": a.get("size", 0)}
                  for a in data.get("assets", [])]
        return tag, notes, page_url, assets
    except Exception:
        try:
            req = urllib.request.Request("https://github.com/Chemauto/Modify-Video/releases/latest",
                                         headers={"User-Agent": "ModifyVideo/" + APP_VERSION})
            with urllib.request.urlopen(req, timeout=10) as r:
                m = re.search(r"/releases/tag/(v[\d.]+)", r.geturl())
            tag = m.group(1) if m else ""
            page_url = f"https://github.com/Chemauto/Modify-Video/releases/tag/{tag}" if tag else ""
            v = tag.lstrip("v")
            assets = [
                {"name": f"ModifyVideo-{v}-setup.exe",
                 "url": f"{DOWNLOAD_URL_PREFIX}{tag}/ModifyVideo-{v}-setup.exe", "size": 0},
                {"name": f"modify-video_{v}_all.deb",
                 "url": f"{DOWNLOAD_URL_PREFIX}{tag}/modify-video_{v}_all.deb", "size": 0},
            ] if tag else []
            return tag, "", page_url, assets
        except Exception as e2:
            raise RuntimeError(f"无法连接 GitHub：{e2}")


def pick_update_asset(assets):
    pattern = r"-setup\.exe$" if os.name == "nt" else r"_all\.deb$"
    for a in assets:
        if re.search(pattern, a.get("name", "")):
            return a
    return None


def downloads_dir():
    d = os.path.join(os.path.expanduser("~"), "Downloads")
    return d if os.path.isdir(d) else os.path.expanduser("~")


def schedule_restart(delay=1.5):
    """延迟后以独立进程重启应用（deb / 源码方式）；Windows 安装器负责自身重启"""
    def _do():
        if os.name == "posix":
            if getattr(sys, "frozen", False):
                cmd = [sys.executable]
            elif shutil.which("modify-video"):
                cmd = ["modify-video"]
            else:
                cmd = [sys.executable, os.path.join(BASE_DIR, "app.py")]
            subprocess.Popen(["setsid"] + cmd, start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             stdin=subprocess.DEVNULL)
        else:
            subprocess.Popen([sys.executable, os.path.join(BASE_DIR, "app.py")],
                             creationflags=CREATE_NO_WINDOW)
        os._exit(0)
    threading.Timer(delay, _do).start()


def install_deb_linux(deb_path):
    """静默安装 deb：WSL 走 wsl -u root，桌面走 pkexec / sudo -n；返回 (是否成功, 说明)"""
    install_cmd = f"DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall '{deb_path}'"
    attempts = []
    if is_wsl() and shutil.which("wsl.exe"):
        attempts.append(["wsl.exe", "-u", "root", "--", "bash", "-c", install_cmd])
    if shutil.which("pkexec"):
        attempts.append(["pkexec", "bash", "-c", install_cmd])
    if shutil.which("sudo"):
        attempts.append(["sudo", "-n", "bash", "-c", install_cmd])
    last_err = "系统缺少可用的提权组件（pkexec）"
    for cmd in attempts:
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, errors="replace",
                               timeout=300, creationflags=CREATE_NO_WINDOW)
            if r.returncode == 0:
                return True, "installed"
            last_err = ((r.stderr or "") + (r.stdout or "")).strip().splitlines()
            last_err = last_err[-1][:200] if last_err else f"退出码 {r.returncode}"
        except Exception as e:
            last_err = str(e)[:200]
    return False, last_err


@app.get("/api/update/check")
def api_update_check():
    try:
        tag, notes, page_url, assets = query_latest_release()
    except RuntimeError as e:
        return jsonify({"error": str(e)}), 502
    latest, current = parse_ver(tag), parse_ver(APP_VERSION)
    return jsonify({
        "current": APP_VERSION,
        "latest": tag,
        "updateAvailable": bool(latest and current and latest > current),
        "notes": notes,
        "url": page_url,
        "assets": assets,
        "mode": update_mode(),
    })


@app.post("/api/update/install")
def api_update_install():
    """一键更新：自动下载 → 自动安装 → 自动重启，全程无需手动操作"""
    mode = update_mode()
    try:
        tag, notes, page_url, assets = query_latest_release()
    except RuntimeError as e:
        return jsonify({"error": str(e)}), 502
    latest, current = parse_ver(tag), parse_ver(APP_VERSION)
    if not (latest and current and latest > current):
        return jsonify({"ok": False, "message": f"已是最新版本 v{APP_VERSION}"})

    asset = pick_update_asset(assets)
    if not asset:
        return jsonify({"error": "最新版本缺少适配当前系统的安装包"}), 404

    if mode == "source":
        try:
            r = subprocess.run(["git", "-C", BASE_DIR, "pull", "--ff-only"],
                               capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=300)
            if r.returncode != 0:
                out = ((r.stdout or "") + (r.stderr or "")).strip().splitlines()
                detail = out[-1][:200] if out else f"退出码 {r.returncode}"
                return jsonify({"error": f"git 同步失败：{detail}"}), 500
        except FileNotFoundError:
            return jsonify({"error": "未安装 git，无法同步更新"}), 400
        except Exception as e:
            return jsonify({"error": f"git 同步失败：{e}"}), 500
        schedule_restart()
        return jsonify({"ok": True, "stage": "restarting",
                        "message": "代码已同步，应用即将自动重启"})

    dest = os.path.join(downloads_dir(), asset["name"])
    try:
        download_with_progress(asset["url"], dest)
    except Exception as e:
        return jsonify({"error": f"下载失败：{e}"}), 502

    if mode == "exe":
        try:
            subprocess.Popen([dest, "/SILENT", "/SUPPRESSMSGBOXES",
                              "/CLOSEAPPLICATIONS", "/RESTARTEXITAPPLICATION"],
                             creationflags=CREATE_NO_WINDOW, detached_process=True)
        except Exception as e:
            return jsonify({"error": f"安装程序启动失败：{e}，可手动运行 {dest}"}), 500
        return jsonify({"ok": True, "stage": "installing",
                        "message": "安装程序已启动，应用将自动关闭并重启"})

    ok, detail = install_deb_linux(dest)
    if not ok:
        return jsonify({"ok": False, "needsManual": True,
                        "command": f"sudo apt install -y --reinstall \"{dest}\"",
                        "message": f"自动安装失败：{detail}。可复制命令手动执行"})
    schedule_restart()
    return jsonify({"ok": True, "stage": "restarting",
                    "message": "安装完成，应用即将自动重启并打开新版本"})


@app.post("/api/reveal")
def api_reveal():
    path = (request.get_json(silent=True) or {}).get("path", "")
    if not os.path.isfile(path):
        return jsonify({"error": "文件不存在"}), 404
    if os.name == "nt":
        subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
    else:
        win_path = ""
        if is_wsl():
            try:
                r = subprocess.run(["wslpath", "-w", path], capture_output=True, text=True)
                win_path = (r.stdout or "").strip()
            except Exception:
                win_path = ""
        if win_path and shutil.which("explorer.exe"):
            subprocess.Popen(["explorer.exe", "/select,", os.path.normpath(win_path)],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            subprocess.Popen(["xdg-open", os.path.dirname(path)])
    return jsonify({"ok": True})


def find_free_port(preferred=8765):
    for p in (preferred, 0):
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", p))
            return s.getsockname()[1]
        except OSError:
            continue
        finally:
            s.close()
    return preferred


if __name__ == "__main__":
    if not ensure_tools():
        print("[X] FFmpeg 未找到且自动下载失败，请手动安装后重新运行：")
        print("    Windows: winget install Gyan.FFmpeg")
        print("    Ubuntu:  sudo apt install ffmpeg")
        print("    或将 ffmpeg / ffprobe 可执行文件放到 bin\\ 目录下。")
        if os.name == "nt":
            input("按回车键退出…")
        sys.exit(1)

    port = find_free_port()
    url = f"http://127.0.0.1:{port}"
    print(f"Modify Video 运行中：{url}（关闭本窗口即退出）")
    if not os.environ.get("VIDEOCHANGE_NO_BROWSER"):
        threading.Timer(1.0, lambda: open_ui(url)).start()
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
