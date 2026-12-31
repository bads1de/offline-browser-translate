#!/usr/bin/env python3
"""
End-to-end Playwright test suite for Locallate (MV3 browser extension).

Runs completely offline using:
  1. An embedded mock OpenAI/LMStudio-compatible server supporting both text
     translation (JSON batch & plain text) and Vision OCR (dots-json bboxes).
  2. An embedded fixture HTTP server serving a test English page + PNG image.
  3. Dynamically generated text PDF and scanned (image-only) PDF fixtures.

Usage:
  python tests/e2e/run-e2e.py
"""

from __future__ import annotations

import base64
import http.server
import json
import os
import re
import shutil
import socketserver
import struct
import sys
import tempfile
import threading
import time
import zlib
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[2]

PASS = 0
FAIL = 0


def safe_print_line(text: str) -> None:
    try:
        print(text)
    except UnicodeEncodeError:
        print(text.encode("ascii", "backslashreplace").decode("ascii"))


def check(name: str, condition: bool, detail: object = None) -> None:
    global PASS, FAIL
    if condition:
        PASS += 1
        safe_print_line(f"  ok  {name}")
    else:
        FAIL += 1
        safe_print_line(f"FAIL  {name}")
        if detail is not None:
            safe_print_line(f"      {detail}")


def overlay_shadow_text_via_cdp(cdp) -> str:
    doc = cdp.send("DOM.getDocument", {"depth": -1, "pierce": True})
    chunks: list[str] = []

    def walk(node: dict) -> None:
        if node.get("nodeType") == 3:
            chunks.append(node.get("nodeValue", ""))
        for child in node.get("children") or []:
            walk(child)
        for root in node.get("shadowRoots") or []:
            walk(root)

    def find_host(node: dict) -> bool:
        attrs = node.get("attributes") or []
        attr_map = dict(zip(attrs[0::2], attrs[1::2]))
        if attr_map.get("id") == "lct-image-overlay":
            for root in node.get("shadowRoots") or []:
                walk(root)
            return True
        for child in node.get("children") or []:
            if find_host(child):
                return True
        for root in node.get("shadowRoots") or []:
            if find_host(root):
                return True
        return False

    find_host(doc["root"])
    return "\n".join(chunks)


def wait_for_cdp_text(page, cdp, needle: str, timeout_ms: int = 15000) -> str:
    deadline = time.time() + timeout_ms / 1000
    text = ""
    while time.time() < deadline:
        text = overlay_shadow_text_via_cdp(cdp)
        if needle in text:
            return text
        page.wait_for_timeout(200)
    return text


def load_pdf_in_viewer(page, pdf_path: Path) -> None:
    # Navigate to a fresh viewer URL so the previous PDF's ?id= does not
    # auto-reopen. The viewer starts OCR/translation automatically after load.
    viewer_url = page.url.split("?")[0]
    page.goto(f"{viewer_url}?e2e={time.time_ns()}", wait_until="domcontentloaded")
    page.wait_for_selector("#pdfFileInput", state="attached", timeout=10000)
    page.set_input_files("#pdfFileInput", str(pdf_path))


def _node_attr(node: dict, name: str):
    attrs = node.get("attributes") or []
    for i in range(0, len(attrs) - 1, 2):
        if attrs[i] == name:
            return attrs[i + 1]
    return None


def _node_has_attr(node: dict, name: str) -> bool:
    attrs = node.get("attributes") or []
    return any(attrs[i] == name for i in range(0, len(attrs), 2))


def _node_text(node: dict) -> str:
    if node.get("nodeType") == 3:
        return node.get("nodeValue", "")
    return "".join(_node_text(child) for child in node.get("children") or [])


def shadow_host_nodes(cdp, host_id: str) -> list[dict]:
    doc = cdp.send("DOM.getDocument", {"depth": -1, "pierce": True})
    nodes: list[dict] = []

    def collect(node: dict) -> None:
        nodes.append(node)
        for child in node.get("children") or []:
            collect(child)
        for root in node.get("shadowRoots") or []:
            collect(root)

    def find_host(node: dict) -> bool:
        if _node_attr(node, "id") == host_id:
            for root in node.get("shadowRoots") or []:
                collect(root)
            return True
        for child in node.get("children") or []:
            if find_host(child):
                return True
        for root in node.get("shadowRoots") or []:
            if find_host(root):
                return True
        return False

    find_host(doc["root"])
    return nodes


def wait_shadow(cdp, page, host_id: str, predicate, timeout_ms: int = 10000):
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        value = predicate(shadow_host_nodes(cdp, host_id))
        if value:
            return value
        page.wait_for_timeout(100)
    return None


def shadow_node(cdp, host_id: str, *, node_id: str | None = None):
    for node in shadow_host_nodes(cdp, host_id):
        if node_id is not None and _node_attr(node, "id") != node_id:
            continue
        return node
    return None


def shadow_nodes_by_class(cdp, class_name: str) -> list[dict]:
    doc = cdp.send("DOM.getDocument", {"depth": -1, "pierce": True})
    nodes: list[dict] = []

    def collect(node: dict) -> None:
        nodes.append(node)
        for child in node.get("children") or []:
            collect(child)
        for root in node.get("shadowRoots") or []:
            collect(root)

    def find(node: dict) -> bool:
        cls = (_node_attr(node, "class") or "").split()
        if class_name in cls:
            for root in node.get("shadowRoots") or []:
                collect(root)
            return True
        for child in node.get("children") or []:
            if find(child):
                return True
        for root in node.get("shadowRoots") or []:
            if find(root):
                return True
        return False

    find(doc["root"])
    return nodes


def wait_shadow_by_class(cdp, page, class_name: str, predicate, timeout_ms: int = 10000):
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        value = predicate(shadow_nodes_by_class(cdp, class_name))
        if value:
            return value
        page.wait_for_timeout(100)
    return None


def shadow_find_button(nodes: list[dict], labels: set[str]):
    for node in nodes:
        if str(node.get("nodeName", "")).upper() == "BUTTON" and _node_text(node).strip() in labels:
            return node
    return None


def cdp_click_node(page, cdp, node: dict) -> None:
    nid = node["nodeId"]
    cdp.send("DOM.scrollIntoViewIfNeeded", {"nodeId": nid})
    model = cdp.send("DOM.getBoxModel", {"nodeId": nid})["model"]
    quad = model["content"]
    cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4
    cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4
    page.mouse.click(cx, cy)


# =============================================================================
# Pure-Python binary fixture generators (PNG + Text PDF + Image-Only Scanned PDF)
# =============================================================================


def make_png(width: int = 240, height: int = 120) -> bytes:
    """Create a valid RGB PNG image without external libraries."""
    raw_rows = []
    for y in range(height):
        # Filter type 0 + RGB pixels (light background with dark horizontal bands)
        band = (30 <= y <= 50) or (70 <= y <= 90)
        pixel = b"\x20\x20\x20" if band else b"\xf5\xf5\xf5"
        raw_rows.append(b"\x00" + pixel * width)
    compressed = zlib.compress(b"".join(raw_rows), level=6)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", compressed)
        + chunk(b"IEND", b"")
    )


def build_pdf(objects: list[bytes]) -> bytes:
    """Assemble PDF 1.4 bytes from 1-indexed object bodies."""
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for idx, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out.extend(f"{idx} 0 obj\n".encode("ascii"))
        out.extend(body)
        out.extend(b"\nendobj\n")
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(out)


def make_text_pdf() -> bytes:
    stream = (
        b"BT /F1 12 Tf 1 0 0 1 72 720 Tm (Local LLM translation works offline.) Tj ET\n"
        b"BT /F1 12 Tf 1 0 0 1 72 680 Tm (Second paragraph for PDF overlay test.) Tj ET"
    )
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    return build_pdf(objs)


def make_scanned_image_pdf() -> bytes:
    """Create a 1-page PDF with NO text layer and a painted RGB Image XObject."""
    w, h = 64, 48
    img_raw = zlib.compress((b"\xe8\xe8\xe8" * w) * h)
    # Paint image XObject /Im0 covering the page area
    page_stream = b"q 500 0 0 380 56 320 cm /Im0 Do Q"
    img_obj = (
        f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} "
        f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {len(img_raw)} >>\nstream\n".encode(
            "ascii"
        )
        + img_raw
        + b"\nendstream"
    )
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(page_stream)} >>\nstream\n".encode("ascii") + page_stream + b"\nendstream",
        img_obj,
    ]
    return build_pdf(objs)


def make_multipage_text_pdf() -> bytes:
    """Create a 2-page text-layer PDF with distinct paragraphs per page."""
    page1 = (
        b"BT /F1 12 Tf 1 0 0 1 72 720 Tm (First page alpha sentence.) Tj ET\n"
        b"BT /F1 12 Tf 1 0 0 1 72 680 Tm (First page beta paragraph.) Tj ET"
    )
    page2 = (
        b"BT /F1 12 Tf 1 0 0 1 72 720 Tm (Second page gamma sentence.) Tj ET\n"
        b"BT /F1 12 Tf 1 0 0 1 72 680 Tm (Second page delta paragraph.) Tj ET"
    )
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(page1)} >>\nstream\n".encode("ascii") + page1 + b"\nendstream",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
        f"<< /Length {len(page2)} >>\nstream\n".encode("ascii") + page2 + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    return build_pdf(objs)


# =============================================================================
# Embedded Mock LLM + Vision OCR Server & Fixture HTTP Server
# =============================================================================


class MockState:
    def __init__(self) -> None:
        self.translate_requests = 0
        self.ocr_requests = 0
        self.models_requests = 0
        self.ollama_requests = 0
        self.fail_ocr = False
        self.fail_ocr_status = 500
        self.fail_translate = False
        self.fail_translate_status = 500
        self.translate_delay_ms = 0
        self.translate_prompts: list[str] = []


class E2EServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_mock_llm_server(state: MockState):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):  # silence request spam
            pass

        def _send_json(self, status: int, payload: dict) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.end_headers()
            try:
                self.wfile.write(raw)
            except ConnectionError:
                pass

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.end_headers()

        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/v1/models":
                state.models_requests += 1
                self._send_json(
                    200,
                    {
                        "data": [
                            {"id": "mock-translate-model", "object": "model"},
                            {"id": "mock-dots-ocr", "object": "model"},
                        ]
                    },
                )
                return
            if path == "/api/tags":
                state.models_requests += 1
                self._send_json(
                    200,
                    {
                        "models": [
                            {"name": "mock-ollama-model", "model": "mock-ollama-model"},
                        ]
                    },
                )
                return
            self._send_json(404, {"error": f"not found: {path}"})

        def _translation_reply(self, text: str) -> str:
            batch = []
            for line in str(text).splitlines():
                m = re.match(r"^\s*\[(\d+)\]:\s?(.*)$", line)
                if m:
                    batch.append((int(m.group(1)), m.group(2)))
            if batch:
                return json.dumps(
                    {
                        "translations": [
                            {"id": idx, "text": f"【訳{idx}】{txt[:24]}"}
                            for idx, txt in batch
                        ]
                    },
                    ensure_ascii=False,
                )
            return f"【訳】{str(text).strip()[:40]}"

        def do_POST(self):
            path = self.path.split("?")[0]
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            body = json.loads(raw.decode("utf-8") or "{}")

            if path == "/api/show":
                self._send_json(200, {"model_info": {"llama.context_length": 8192}})
                return
            if path == "/api/generate":
                state.ollama_requests += 1
                prompt_text = str(body.get("prompt") or "")
                state.translate_prompts.append(prompt_text)
                if state.fail_translate:
                    self._send_json(
                        state.fail_translate_status,
                        {"error": {"message": "mock translate failure"}},
                    )
                    return
                reply = self._translation_reply(prompt_text)
                self._send_json(
                    200,
                    {
                        "model": body.get("model", "mock-ollama-model"),
                        "response": reply,
                        "done": True,
                        "done_reason": "stop",
                    },
                )
                return

            messages = body.get("messages") or []

            # Detect Vision OCR requests (OpenAI image_url content part)
            has_image = False
            last_user_text = ""
            for msg in messages:
                if msg.get("role") != "user":
                    continue
                content = msg.get("content")
                if isinstance(content, list):
                    for part in content:
                        if isinstance(part, dict) and part.get("type") == "image_url":
                            has_image = True
                        elif isinstance(part, dict) and part.get("type") == "text":
                            last_user_text = part.get("text", "")
                elif isinstance(content, str):
                    last_user_text = content

            if has_image:
                state.ocr_requests += 1
                if state.fail_ocr:
                    self._send_json(
                        state.fail_ocr_status,
                        {"error": {"message": "mock OCR failure"}},
                    )
                    return
                # dots-json positioned OCR output (0..1000 normalized coords)
                ocr_blocks = [
                    {
                        "bbox": [80, 120, 880, 230],
                        "category": "Text",
                        "text": "Scanned heading extracted by OCR",
                    },
                    {
                        "bbox": [80, 280, 880, 390],
                        "category": "Text",
                        "text": "Second scanned line from image",
                    },
                ]
                if "bbox" in last_user_text or "Return JSON" in last_user_text or '"lines"' in last_user_text:
                    reply = json.dumps(ocr_blocks, ensure_ascii=False)
                else:
                    reply = "Scanned heading extracted by OCR\nSecond scanned line from image"
            else:
                state.translate_requests += 1
                state.translate_prompts.append(str(last_user_text))
                if state.fail_translate:
                    self._send_json(
                        state.fail_translate_status,
                        {"error": {"message": "mock translate failure"}},
                    )
                    return
                if state.translate_delay_ms > 0:
                    time.sleep(state.translate_delay_ms / 1000.0)
                reply = self._translation_reply(last_user_text)

            self._send_json(
                200,
                {
                    "id": "mock-chat",
                    "object": "chat.completion",
                    "model": body.get("model", "mock-translate-model"),
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": reply},
                        }
                    ],
                },
            )

    server = E2EServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def start_fixture_server(png_bytes: bytes):
    online_pdf = make_text_pdf()
    page_html = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Locallate E2E Test Page</title></head>
<body>
  <main>
    <h1 id="title">Welcome to the Offline Translation Demo</h1>
    <p id="p1">Privacy-first browser translation runs completely on your local machine.</p>
    <p id="p2">Every paragraph on this page should be translated deterministically by the mock server.</p>
    <img id="test-img" src="/sample.png" width="240" height="120" alt="Sample diagram">
  </main>
</body>
</html>
""".encode(
        "utf-8"
    )

    compose_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Locallate Compose Fixture</title>
<style>
  body { font-family: sans-serif; margin: 14px; }
  textarea { width: 380px; height: 48px; display: block; margin-bottom: 8px; }
  #editable, #rich { width: 380px; min-height: 36px; border: 1px solid #999; margin-bottom: 8px; padding: 6px; }
  #plainInput { width: 380px; padding: 6px; }
</style></head>
<body>
  <textarea id="draft">Draft email text for compose translation.</textarea>
  <textarea id="empty"></textarea>
  <textarea id="secret" name="password">Sensitive draft</textarea>
  <textarea id="readonly" readonly>Read only draft</textarea>
  <textarea id="ignored" translate="no">Ignored draft</textarea>
  <div id="editable" contenteditable="true">Editable draft text for compose.</div>
  <div id="rich" contenteditable="true"><b>Bold</b> rich text draft</div>
  <input id="plainInput" type="text" value="Plain input draft">
</body>
</html>
""".encode("utf-8")

    glossary_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Locallate Glossary Fixture</title></head>
<body>
  <main>
    <h1 id="g-title">Abort</h1>
    <p id="g-p1">The Abort button stops the request.</p>
    <p id="g-p2">Keep the Offline mode enabled.</p>
  </main>
</body>
</html>
""".encode("utf-8")

    cache_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Locallate Cache Fixture</title></head>
<body>
  <main>
    <h1 id="c-title">Cache heading sample text</h1>
    <p id="c-p1">Repeated paragraph for cache validation.</p>
    <p id="c-p2">Repeated paragraph for cache validation.</p>
  </main>
</body>
</html>
""".encode("utf-8")

    selection_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Locallate Selection Fixture</title>
<style>
  body { font-family: sans-serif; margin: 16px; }
  p { width: 460px; padding: 8px; margin: 10px 0; border: 1px solid #ddd; }
  #s-input { width: 460px; padding: 6px; }
</style></head>
<body>
  <h1 id="s-title">Selection Fixture</h1>
  <p id="s-select">This paragraph is meant for selection translation.</p>
  <p id="s-hover">This paragraph is meant for hover translation.</p>
  <input id="s-input" type="text" value="Input field selection text">
</body>
</html>
""".encode("utf-8")

    pages = {
        "/page.html": page_html,
        "/compose.html": compose_html,
        "/glossary.html": glossary_html,
        "/cache.html": cache_html,
        "/selection.html": selection_html,
    }

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_GET(self):
            path = self.path.split("?")[0]
            if path in pages:
                body = pages[path]
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except ConnectionError:
                    pass
                return
            if path == "/sample.png":
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(png_bytes)))
                self.end_headers()
                try:
                    self.wfile.write(png_bytes)
                except ConnectionError:
                    pass
                return
            if path in ("/online-doc", "/online-doc.pdf"):
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(len(online_pdf)))
                self.end_headers()
                try:
                    self.wfile.write(online_pdf)
                except ConnectionError:
                    pass
                return
            self.send_response(404)
            self.end_headers()

    server = E2EServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def find_browser_executable() -> str | None:
    override = os.environ.get("E2E_BROWSER")
    if override and os.path.exists(override):
        return override
    # Default to Playwright's bundled Chromium (supports --load-extension cleanly
    # in --headless=new, unlike branded Chrome 137+ stable).
    return None


def main() -> int:
    mock_state = MockState()
    png_bytes = make_png()
    llm_server, llm_port = start_mock_llm_server(mock_state)
    fixture_server, fixture_port = start_fixture_server(png_bytes)
    llm_url = f"http://127.0.0.1:{llm_port}"
    fixture_url = f"http://localhost:{fixture_port}"

    tmp_dir = Path(tempfile.mkdtemp(prefix="locallate-e2e-"))
    profile_dir = tmp_dir / "browser-profile"
    text_pdf_path = tmp_dir / "text-sample.pdf"
    scanned_pdf_path = tmp_dir / "scanned-image.pdf"
    multi_pdf_path = tmp_dir / "multi-text.pdf"
    text_pdf_path.write_bytes(make_text_pdf())
    scanned_pdf_path.write_bytes(make_scanned_image_pdf())
    multi_pdf_path.write_bytes(make_multipage_text_pdf())

    exe = find_browser_executable()
    headed = os.environ.get("E2E_HEADED") == "1"
    print(f"Using browser: {exe or 'playwright-bundled chromium'} (headed={headed})")
    print(f"Mock LLM: {llm_url} | Fixture site: {fixture_url}\n")

    try:
        with sync_playwright() as p:
            args = [
                f"--disable-extensions-except={REPO_ROOT}",
                f"--load-extension={REPO_ROOT}",
                "--no-sandbox",
                "--disable-gpu",
            ]
            if not headed:
                args.insert(0, "--headless=new")
            launch_kwargs = {
                "user_data_dir": str(profile_dir),
                "headless": False,
                "ignore_default_args": [
                    "--disable-extensions",
                    "--disable-component-extensions-with-background-pages",
                ],
                "args": args,
            }
            if exe:
                launch_kwargs["executable_path"] = exe

            context = p.chromium.launch_persistent_context(**launch_kwargs)
            try:
                # -------------------------------------------------------------
                # E2E-1: Extension loads & MV3 service worker registers
                # -------------------------------------------------------------
                print("1. Extension load & Service Worker:")
                sw = (
                    context.service_workers[0]
                    if context.service_workers
                    else context.wait_for_event("serviceworker", timeout=15000)
                )
                ext_id = sw.url.split("/")[2]
                check("MV3 service worker starts and exposes extension ID", bool(ext_id), sw.url)

                # Wait for initial settings load to settle, then seed mock LLM & OCR settings
                seeded = sw.evaluate(
                    """async (llmUrl) => {
                        await self.LctBgSettings.getSettings();
                        await new Promise(r => setTimeout(r, 300));
                        return await self.LctBgSettings.saveSettings({
                            provider: 'lmstudio',
                            lmstudioUrl: llmUrl,
                            selectedModel: 'mock-translate-model',
                            requestFormat: 'default',
                            sourceLanguage: 'en',
                            targetLanguage: 'ja',
                            pdfOcrEnabled: true,
                            pdfOcrModel: 'mock-dots-ocr',
                            pdfOcrProfile: 'dots-json',
                            imageTranslationEnabled: true,
                            cacheMode: 'off',
                            pageTranslationMode: 'replace'
                        });
                    }""",
                    llm_url,
                )
                check(
                    "Background LctBgSettings persists mock LLM & OCR configuration",
                    seeded.get("lmstudioUrl") == llm_url
                    and seeded.get("pdfOcrModel") == "mock-dots-ocr",
                    seeded,
                )

                # -------------------------------------------------------------
                # E2E-2: Options page (load, search, tab switch, save & reload)
                # -------------------------------------------------------------
                print("2. Options page (settings, search, tabs, persistence):")
                opt_page = context.new_page()
                opt_errors = []
                opt_page.on("pageerror", lambda err: opt_errors.append(str(err)))
                opt_page.goto(f"chrome-extension://{ext_id}/options/options.html", wait_until="domcontentloaded")
                opt_page.wait_for_selector("#lmstudioUrl", timeout=10000)
                opt_page.wait_for_function(
                    f"() => document.getElementById('lmstudioUrl')?.value === '{llm_url}'",
                    timeout=10000,
                )
                check(
                    "Options page loads persisted mock server URL without page errors",
                    opt_page.input_value("#lmstudioUrl") == llm_url and len(opt_errors) == 0,
                    {"url": opt_page.input_value("#lmstudioUrl"), "errors": opt_errors},
                )

                # Sidebar search filters settings across categories
                opt_page.fill("#settingsSearch", "OCR")
                opt_page.wait_for_timeout(150)
                ocr_section_visible = opt_page.locator("#section-pdf").is_visible()
                check("Options cross-category search reveals matching PDF OCR section", ocr_section_visible)
                opt_page.fill("#settingsSearch", "")

                # Toggle pageBilingualMode and save -> reload persists it
                opt_page.click('a.nav-link[data-section="section-browsing"]')
                bilingual_switch = opt_page.locator("label.switch:has(#pageBilingualMode)")
                bilingual_switch.wait_for(state="visible", timeout=5000)
                if not opt_page.locator("#pageBilingualMode").is_checked():
                    bilingual_switch.click()
                opt_page.click("#saveSettings")
                opt_page.wait_for_timeout(400)
                opt_page.reload(wait_until="domcontentloaded")
                opt_page.wait_for_function(
                    "() => document.getElementById('pageBilingualMode')?.checked === true",
                    timeout=10000,
                )
                check("Options save persists bilingual toggle across page reload", True)

                # Restore replace mode for clean page translation test
                sw.evaluate("() => self.LctBgSettings.saveSettings({ pageTranslationMode: 'replace' })")
                opt_page.close()

                # -------------------------------------------------------------
                # E2E-3: Translator page (input -> translate -> output)
                # -------------------------------------------------------------
                print("3. Translator page (standalone translation UI):")
                tr_page = context.new_page()
                tr_errors = []
                tr_page.on("pageerror", lambda err: tr_errors.append(str(err)))
                tr_page.goto(f"chrome-extension://{ext_id}/translator/translator.html", wait_until="domcontentloaded")
                tr_page.wait_for_selector("#sourceText", timeout=10000)
                tr_page.fill("#sourceText", "Hello from Playwright E2E test.")
                tr_page.click("#translateBtn")
                tr_page.wait_for_function(
                    "() => (document.getElementById('targetOutput')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                out_text = tr_page.locator("#targetOutput").inner_text()
                check(
                    "Translator page translates input via mock LLM and renders result",
                    "【訳" in out_text and len(tr_errors) == 0,
                    {"out_text": out_text, "errors": tr_errors},
                )

                # E2E-3b: Whole-file SRT translation (bilingual + saved job resume after reload)
                tr_page.click("#modeTabFile")
                srt_path = tmp_dir / "sample-sub.srt"
                srt_path.write_text(
                    "1\n00:00:01,000 --> 00:00:03,000\nFirst subtitle line.\n\n"
                    "2\n00:00:04,000 --> 00:00:06,000\nSecond subtitle line.\n",
                    encoding="utf-8",
                )
                tr_page.set_input_files("#fileInput", str(srt_path))
                tr_page.wait_for_selector("#fileWorkspace:not([hidden])", timeout=10000)
                tr_page.check("#fileBilingualToggle")
                tr_page.click("#fileStartBtn")
                tr_page.wait_for_function(
                    "() => Array.from(document.querySelectorAll('.file-preview-trans:not(.pending)')).length === 2",
                    timeout=15000,
                )
                srt_preview = tr_page.locator("#filePreviewList").inner_text()
                check(
                    "File tab translates SRT cues and keeps timecode labels",
                    "00:00:01,000" in srt_preview and "【訳" in srt_preview,
                    srt_preview,
                )

                tr_page.reload(wait_until="domcontentloaded")
                tr_page.wait_for_selector("#modeTabFile", timeout=10000)
                tr_page.click("#modeTabFile")
                tr_page.wait_for_selector("#savedJobsSection:not([hidden])", timeout=10000)
                saved_text = tr_page.locator("#savedJobsList").inner_text()
                check(
                    "Reloading Translator page lists saved SRT job for resume",
                    "sample-sub.srt" in saved_text and "2/2" in saved_text,
                    saved_text,
                )

                # E2E-3c: Markdown file preserves fenced code block
                md_path = tmp_dir / "doc.md"
                md_path.write_text(
                    "# Guide Title\n\n```js\nconst untouched = 123;\n```\n\nBody paragraph text.\n",
                    encoding="utf-8",
                )
                tr_page.set_input_files("#fileInput", str(md_path))
                tr_page.wait_for_function(
                    "() => document.getElementById('fileName')?.textContent === 'doc.md'",
                    timeout=10000,
                )
                tr_page.click("#fileStartBtn")
                tr_page.wait_for_function(
                    "() => Array.from(document.querySelectorAll('.file-preview-trans:not(.pending)')).length === 2",
                    timeout=15000,
                )
                md_preview = tr_page.locator("#filePreviewList").inner_text()
                check(
                    "File tab translates Markdown prose and excludes code fence",
                    "Guide Title" in md_preview
                    and "Body paragraph text." in md_preview
                    and "const untouched" not in md_preview,
                    md_preview,
                )

                # E2E-3d: PDF upload with page range in File tab
                tr_page.set_input_files("#fileInput", str(multi_pdf_path))
                tr_page.wait_for_function(
                    "() => document.getElementById('fileName')?.textContent === 'multi-text.pdf'",
                    timeout=15000,
                )
                tr_page.fill("#fileRangeInput", "1")
                tr_page.click("#fileStartBtn")
                tr_page.wait_for_function(
                    "() => (document.getElementById('fileProgressText')?.textContent || '').includes('完了') "
                    "|| (document.getElementById('fileProgressText')?.textContent || '').includes('Completed')",
                    timeout=20000,
                )
                pdf_file_preview = tr_page.locator("#filePreviewList").inner_text()
                check(
                    "File tab translates only the selected PDF page range",
                    "First page alpha" in pdf_file_preview
                    and "【訳" in pdf_file_preview
                    and "Second page gamma" not in pdf_file_preview
                    and len(tr_errors) == 0,
                    {"preview": pdf_file_preview, "errors": tr_errors},
                )
                tr_page.close()

                # -------------------------------------------------------------
                # E2E-4: Real web page translation & bilingual mode
                # -------------------------------------------------------------
                print("4. Web page translation & bilingual mode:")
                web_page = context.new_page()
                web_page.goto(f"{fixture_url}/page.html", wait_until="networkidle")

                # Trigger page translation via background LctBgContent.translatePageInTab
                tab_id = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url && x.url.startsWith(targetUrl));
                        if (!t) return null;
                        await self.LctBgContent.translatePageInTab(t.id);
                        return t.id;
                    }""",
                    f"{fixture_url}/page.html",
                )
                check("Located fixture tab and triggered page translation", isinstance(tab_id, int), tab_id)

                web_page.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                p1_text = web_page.locator("#p1").inner_text()
                check("Page paragraph #p1 is translated in-place", "【訳" in p1_text, p1_text)

                # Switch to bilingual mode on a fresh page load
                sw.evaluate("() => self.LctBgSettings.saveSettings({ pageTranslationMode: 'bilingual' })")
                web_page.reload(wait_until="networkidle")
                sw.evaluate("(id) => self.LctBgContent.translatePageInTab(id)", tab_id)
                web_page.wait_for_function(
                    "() => document.querySelectorAll('.lct-bilingual-translation').length > 0",
                    timeout=15000,
                )
                bilingual_count = web_page.locator(".lct-bilingual-translation").count()
                orig_kept = "Privacy-first browser translation" in web_page.locator("#p1").inner_text()
                check(
                    "Bilingual mode renders translated companion nodes while keeping original text",
                    bilingual_count > 0 and orig_kept,
                    {"bilingual_count": bilingual_count, "orig_kept": orig_kept},
                )

                # -------------------------------------------------------------
                # E2E-5: Image translation (right-click flow -> Vision OCR -> overlay)
                # -------------------------------------------------------------
                print("5. Image translation (Vision OCR -> on-page overlay):")
                ocr_before_img = mock_state.ocr_requests
                img_data_url = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
                sw.evaluate(
                    """async ({ tabId, srcUrl, imageDataUrl }) => {
                        await self.LctBgContent.translateImageInTab(tabId, { srcUrl, imageDataUrl });
                    }""",
                    {
                        "tabId": tab_id,
                        "srcUrl": f"{fixture_url}/sample.png",
                        "imageDataUrl": img_data_url,
                    },
                )
                cdp = context.new_cdp_session(web_page)
                overlay_text = wait_for_cdp_text(web_page, cdp, "【訳", timeout_ms=15000)
                check(
                    "Image translation calls Vision OCR and renders translated overlay in Shadow DOM",
                    mock_state.ocr_requests > ocr_before_img and "【訳" in overlay_text,
                    {"ocr_delta": mock_state.ocr_requests - ocr_before_img, "overlay_text": overlay_text[-300:]},
                )

                web_page.keyboard.press("Escape")
                for _ in range(60):
                    closed_text = overlay_shadow_text_via_cdp(cdp)
                    if "【訳" not in closed_text:
                        break
                    web_page.wait_for_timeout(100)
                closed_text = overlay_shadow_text_via_cdp(cdp)
                check(
                    "Escape closes the image translation overlay",
                    "【訳" not in closed_text,
                    {"overlay_text": closed_text[-300:]},
                )

                ocr_before_reuse = mock_state.ocr_requests
                translate_before_reuse = mock_state.translate_requests
                sw.evaluate(
                    """async ({ tabId, srcUrl, imageDataUrl }) => {
                        await self.LctBgContent.translateImageInTab(tabId, { srcUrl, imageDataUrl });
                    }""",
                    {
                        "tabId": tab_id,
                        "srcUrl": f"{fixture_url}/sample.png",
                        "imageDataUrl": img_data_url,
                    },
                )
                reuse_text = wait_for_cdp_text(web_page, cdp, "【訳", timeout_ms=15000)
                check(
                    "Re-translating the same image reuses the OCR cache",
                    mock_state.ocr_requests == ocr_before_reuse
                    and mock_state.translate_requests > translate_before_reuse
                    and "【訳" in reuse_text,
                    {
                        "ocr_delta": mock_state.ocr_requests - ocr_before_reuse,
                        "translate_delta": mock_state.translate_requests - translate_before_reuse,
                        "overlay_text": reuse_text[-300:],
                    },
                )
                cdp.detach()
                web_page.close()

                # -------------------------------------------------------------
                # E2E-6: PDF Viewer — Text PDF + Scanned Image PDF (Vision OCR)
                # -------------------------------------------------------------
                print("6. PDF Viewer (text PDF translation + scanned image PDF OCR):")
                pdf_page = context.new_page()
                pdf_errors = []
                pdf_page.on("pageerror", lambda err: pdf_errors.append(str(err)))
                pdf_page.goto(f"chrome-extension://{ext_id}/pdf/viewer.html", wait_until="domcontentloaded")
                pdf_page.wait_for_selector("#pdfFileInput", state="attached", timeout=10000)

                # 6a. Text PDF
                pdf_page.set_input_files("#pdfFileInput", str(text_pdf_path))
                pdf_page.wait_for_selector("#pdfStartBtn", state="visible", timeout=10000)
                pdf_page.click("#pdfStartBtn")
                pdf_page.wait_for_function(
                    """() => {
                        const boxes = Array.from(document.querySelectorAll('.pdf-overlay-box'));
                        return boxes.some(b => (b.textContent || '').includes('【訳'));
                    }""",
                    timeout=20000,
                )
                text_boxes = pdf_page.evaluate(
                    "() => Array.from(document.querySelectorAll('.pdf-overlay-box')).map(b => b.textContent.trim()).filter(Boolean)"
                )
                check(
                    "Text PDF extracts paragraphs and paints translated .pdf-overlay-box elements",
                    len(text_boxes) >= 2 and all("【訳" in t for t in text_boxes),
                    text_boxes,
                )

                # Mode switch buttons (bilingual -> original -> overlay)
                pdf_page.click('button[data-mode="bilingual"]')
                bilingual_attr = pdf_page.get_attribute("body", "data-pdf-mode")
                pdf_page.click('button[data-mode="original"]')
                original_attr = pdf_page.get_attribute("body", "data-pdf-mode")
                pdf_page.click('button[data-mode="overlay"]')
                overlay_attr = pdf_page.get_attribute("body", "data-pdf-mode")
                check(
                    "PDF viewer mode buttons switch body[data-pdf-mode] cleanly",
                    bilingual_attr == "bilingual" and original_attr == "original" and overlay_attr == "overlay",
                    (bilingual_attr, original_attr, overlay_attr),
                )

                # 6b. Scanned Image-Only PDF (Vision OCR -> Translation)
                ocr_before_pdf = mock_state.ocr_requests
                load_pdf_in_viewer(pdf_page, scanned_pdf_path)
                pdf_page.wait_for_function(
                    """() => {
                        const boxes = Array.from(document.querySelectorAll('.pdf-overlay-box'));
                        return boxes.some(b => (b.textContent || '').includes('【訳'));
                    }""",
                    timeout=25000,
                )
                ocr_boxes = pdf_page.evaluate(
                    "() => Array.from(document.querySelectorAll('.pdf-overlay-box')).map(b => b.textContent.trim()).filter(Boolean)"
                )
                check(
                    "Scanned image-only PDF triggers Vision OCR and paints translated overlay boxes",
                    mock_state.ocr_requests > ocr_before_pdf
                    and len(ocr_boxes) >= 1
                    and all("【訳" in t for t in ocr_boxes)
                    and len(pdf_errors) == 0,
                    {
                        "ocr_delta": mock_state.ocr_requests - ocr_before_pdf,
                        "ocr_boxes": ocr_boxes,
                        "errors": pdf_errors,
                    },
                )
                ocr_after_6b = mock_state.ocr_requests

                # 6c. Re-open the same scanned PDF -> OCR result comes from cache
                load_pdf_in_viewer(pdf_page, scanned_pdf_path)
                pdf_page.wait_for_function(
                    """() => {
                        const boxes = Array.from(document.querySelectorAll('.pdf-overlay-box'));
                        return boxes.some(b => (b.textContent || '').includes('【訳'));
                    }""",
                    timeout=25000,
                )
                check(
                    "Re-opening the same scanned PDF reuses the OCR cache (no new OCR request)",
                    mock_state.ocr_requests == ocr_after_6b,
                    {"before": ocr_after_6b, "after": mock_state.ocr_requests},
                )

                # 6d. Positionless OCR profile (paddle-ocr -> plain text + bilingual fallback)
                sw.evaluate("() => self.LctBgSettings.saveSettings({ pdfOcrProfile: 'paddle-ocr' })")
                ocr_before_plain = mock_state.ocr_requests
                load_pdf_in_viewer(pdf_page, scanned_pdf_path)
                pdf_page.wait_for_function(
                    """() => Array.from(document.querySelectorAll('.pdf-para[data-source="ocr"] .pdf-para-translation'))
                        .some(el => (el.textContent || '').includes('【訳'))""",
                    timeout=25000,
                )
                plain_mode = pdf_page.get_attribute("body", "data-pdf-mode")
                plain_paras = pdf_page.evaluate(
                    """() => Array.from(document.querySelectorAll('.pdf-para[data-source="ocr"]')).map(el => ({
                        orig: el.querySelector('.pdf-para-original')?.textContent || '',
                        trans: el.querySelector('.pdf-para-translation')?.textContent || ''
                    }))"""
                )
                plain_badge = pdf_page.evaluate("() => document.querySelector('.pdf-ocr-badge')?.textContent || ''")
                check(
                    "Positionless OCR switches to bilingual and keeps OCR original + translation",
                    plain_mode == "bilingual"
                    and len(plain_paras) >= 1
                    and any("Scanned heading" in p["orig"] for p in plain_paras)
                    and all("【訳" in p["trans"] for p in plain_paras if p["trans"].strip())
                    and mock_state.ocr_requests == ocr_before_plain + 1,
                    {
                        "mode": plain_mode,
                        "paras": plain_paras,
                        "badge": plain_badge,
                        "ocr_delta": mock_state.ocr_requests - ocr_before_plain,
                    },
                )
                check("Positionless OCR badge shows OCR・位置なし", "OCR・位置なし" in plain_badge, plain_badge)

                # 6e. OCR failure -> error banner + failed state; re-opening retries and recovers
                sw.evaluate("() => self.LctBgSettings.saveSettings({ pdfOcrProfile: 'glm-json' })")
                ocr_before_fail = mock_state.ocr_requests
                mock_state.fail_ocr = True
                load_pdf_in_viewer(pdf_page, scanned_pdf_path)
                pdf_page.wait_for_function(
                    """() => (document.getElementById('pdfBanner')?.textContent || '').includes('OCR に失敗しました')""",
                    timeout=25000,
                )
                fail_banner = pdf_page.evaluate("() => document.getElementById('pdfBanner')?.textContent || ''")
                fail_state = pdf_page.evaluate(
                    "() => document.querySelector('.pdf-page')?.dataset.ocr || ''"
                )
                fail_badge = pdf_page.evaluate("() => document.querySelector('.pdf-ocr-badge')?.textContent || ''")
                fail_paras = pdf_page.locator('.pdf-para[data-source="ocr"]').count()
                check(
                    "OCR failure shows an error banner and marks the page failed",
                    "OCR に失敗しました" in fail_banner
                    and fail_state == "failed"
                    and "OCR 失敗" in fail_badge
                    and fail_paras == 0
                    and mock_state.ocr_requests == ocr_before_fail + 1,
                    {
                        "banner": fail_banner,
                        "state": fail_state,
                        "badge": fail_badge,
                        "ocr_paras": fail_paras,
                        "ocr_delta": mock_state.ocr_requests - ocr_before_fail,
                    },
                )
                mock_state.fail_ocr = False
                load_pdf_in_viewer(pdf_page, scanned_pdf_path)
                pdf_page.wait_for_function(
                    """() => Array.from(document.querySelectorAll('.pdf-para[data-source="ocr"] .pdf-para-translation'))
                        .some(el => (el.textContent || '').includes('【訳'))""",
                    timeout=25000,
                )
                retry_badge = pdf_page.evaluate("() => document.querySelector('.pdf-ocr-badge')?.textContent || ''")
                check(
                    "Re-opening the scanned PDF after an OCR failure retries and succeeds",
                    mock_state.ocr_requests == ocr_before_fail + 2 and "OCR" in retry_badge,
                    {"ocr_delta": mock_state.ocr_requests - ocr_before_fail, "badge": retry_badge},
                )

                # 6f. PDF viewer page range & automatic translation progress restore
                sw.evaluate("() => self.LctBgSettings.saveSettings({ pdfOcrEnabled: false, cacheMode: 'off' })")
                load_pdf_in_viewer(pdf_page, multi_pdf_path)
                pdf_page.wait_for_function(
                    "() => document.querySelectorAll('.pdf-page').length === 2",
                    timeout=15000,
                )
                # Wait for initial auto-start to finish so saveProgress() commits to IndexedDB
                pdf_page.wait_for_function(
                    "() => Array.from(document.querySelectorAll('.pdf-para-translation')).some(b => (b.textContent || '').includes('【訳')) "
                    "&& (document.getElementById('pdfProgressText')?.textContent || '').includes('完了')",
                    timeout=20000,
                )
                reqs_before_restore = mock_state.translate_requests
                load_pdf_in_viewer(pdf_page, multi_pdf_path)
                pdf_page.wait_for_function(
                    "() => (document.getElementById('pdfBanner')?.textContent || '').includes('前回の途中訳を復元しました')",
                    timeout=20000,
                )
                restore_banner = pdf_page.evaluate("() => document.getElementById('pdfBanner')?.textContent || ''")
                check(
                    "Re-opening a translated PDF restores saved progress without re-translating",
                    "前回の途中訳を復元しました" in restore_banner
                    and mock_state.translate_requests == reqs_before_restore,
                    {"banner": restore_banner, "req_delta": mock_state.translate_requests - reqs_before_restore},
                )
                # Clear saved progress via banner action, then translate only page 1
                pdf_page.locator("#pdfBanner button", has_text="最初からやり直す").click()
                pdf_page.wait_for_function(
                    "() => Array.from(document.querySelectorAll('.pdf-para-translation')).every(el => el.dataset.state === 'pending')",
                    timeout=10000,
                )
                pdf_page.fill("#pdfPageRange", "1")
                pdf_page.click("#pdfStartBtn")
                pdf_page.wait_for_function(
                    "() => (document.getElementById('pdfProgressText')?.textContent || '').includes('完了')",
                    timeout=20000,
                )
                page_states = pdf_page.evaluate(
                    """() => ({
                        p1: Array.from(document.querySelectorAll('.pdf-page:nth-child(1) .pdf-para-translation')).map(el => el.dataset.state),
                        p2: Array.from(document.querySelectorAll('.pdf-page:nth-child(2) .pdf-para-translation')).map(el => el.dataset.state)
                    })"""
                )
                check(
                    "PDF viewer page range translates only page 1 and leaves page 2 pending",
                    len(page_states["p1"]) > 0
                    and all(s == "done" for s in page_states["p1"])
                    and len(page_states["p2"]) > 0
                    and all(s == "pending" for s in page_states["p2"]),
                    page_states,
                )
                sw.evaluate("() => self.LctBgSettings.saveSettings({ pdfOcrEnabled: true, pdfOcrProfile: 'dots-json' })")
                check("No PDF viewer page errors across OCR checks", len(pdf_errors) == 0, pdf_errors)
                pdf_page.close()

                # -------------------------------------------------------------
                # E2E-7: Popup page controls (translate, loading, restore, picker, cancel)
                # -------------------------------------------------------------
                print("7. Popup page controls (translate / restore / picker / cancel):")
                sw.evaluate(
                    """async () => self.LctBgSettings.saveSettings({
                        pageTranslationMode: 'replace',
                        targetLanguage: 'ja',
                        sourceLanguage: 'en',
                        cacheMode: 'off',
                        autoTranslatePages: false,
                        pdfOcrProfile: 'dots-json'
                    })"""
                )
                popup_target = context.new_page()
                popup_target_url = f"{fixture_url}/page.html?case=popup"
                popup_target.goto(popup_target_url, wait_until="networkidle")

                popup_page = context.new_page()
                popup_page.goto(
                    f"chrome-extension://{ext_id}/popup/popup.html",
                    wait_until="domcontentloaded",
                )
                popup_tab = popup_page.evaluate(
                    "async () => { const t = await chrome.tabs.getCurrent(); return t ? { id: t.id, windowId: t.windowId } : null; }"
                )
                popup_tab_info = sw.evaluate(
                    """async ({ targetUrl, popupTabId }) => {
                        const tabs = await chrome.tabs.query({});
                        const target = tabs.find(t => t.url === targetUrl);
                        const popup = tabs.find(t => t.id === popupTabId);
                        if (!target || !popup) return null;
                        if (popup.windowId !== target.windowId) {
                            await chrome.tabs.move(popup.id, { windowId: target.windowId, index: -1 });
                        }
                        await chrome.tabs.update(target.id, { active: true });
                        return { targetId: target.id, popupId: popup.id };
                    }""",
                    {"targetUrl": popup_target_url, "popupTabId": popup_tab["id"] if popup_tab else None},
                )
                check("Popup opened as a tab beside the fixture page", bool(popup_tab_info), popup_tab_info)

                # Reload while the fixture tab is active so init() sees it as the active tab
                popup_page.reload(wait_until="domcontentloaded")
                popup_page.wait_for_function(
                    "() => (document.getElementById('modelTriggerLabel')?.textContent || '').includes('mock-translate-model')",
                    timeout=15000,
                )
                popup_page.wait_for_function(
                    "() => document.getElementById('detectedLang')?.textContent?.trim() === 'English'",
                    timeout=10000,
                )
                popup_page.wait_for_function(
                    "() => !!document.querySelector('#providerStatus .status-dot.connected')",
                    timeout=15000,
                )
                popup_page.wait_for_function(
                    "() => document.getElementById('translateBtn')?.disabled === false",
                    timeout=15000,
                )
                popup_state = popup_page.evaluate(
                    """() => ({
                        model: document.getElementById('modelTriggerLabel')?.textContent || '',
                        lang: document.getElementById('detectedLang')?.textContent || '',
                        dot: document.querySelector('#providerStatus .status-dot')?.className || '',
                        translateDisabled: document.getElementById('translateBtn')?.disabled === true
                    })"""
                )
                check(
                    "Popup initializes model, detected language, provider status and enables Translate",
                    "mock-translate-model" in popup_state["model"]
                    and popup_state["lang"].strip() == "English"
                    and "connected" in popup_state["dot"]
                    and popup_state["translateDisabled"] is False,
                    popup_state,
                )

                # Refresh models button
                models_before_refresh = mock_state.models_requests
                popup_page.locator("#refreshModels").evaluate("el => el.click()")
                deadline = time.time() + 8
                while time.time() < deadline and mock_state.models_requests == models_before_refresh:
                    popup_page.wait_for_timeout(100)
                check(
                    "Popup Refresh models queries the local server",
                    mock_state.models_requests > models_before_refresh,
                    {"before": models_before_refresh, "after": mock_state.models_requests},
                )

                # Translate button: loading state, translated page, completion reset
                mock_state.translate_delay_ms = 600
                popup_page.locator("#translateBtn").evaluate("el => el.click()")
                popup_page.wait_for_function(
                    """() => {
                        const cancel = document.getElementById('cancelBtn');
                        const btn = document.getElementById('translateBtn');
                        const loading = btn?.querySelector('.btn-loading');
                        return !!cancel && !cancel.hidden && !!btn && btn.disabled && !!loading && !loading.hidden;
                    }""",
                    timeout=15000,
                )
                loading_state = popup_page.evaluate(
                    """() => ({
                        cancelHidden: document.getElementById('cancelBtn')?.hidden,
                        translateDisabled: document.getElementById('translateBtn')?.disabled,
                        loadingHidden: document.querySelector('#translateBtn .btn-loading')?.hidden
                    })"""
                )
                check(
                    "Popup Translate click enters loading state with Cancel visible",
                    loading_state["cancelHidden"] is False
                    and loading_state["translateDisabled"] is True
                    and loading_state["loadingHidden"] is False,
                    loading_state,
                )
                popup_target.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                popup_page.wait_for_function(
                    "() => document.getElementById('cancelBtn')?.hidden === true",
                    timeout=10000,
                )
                p1_popup = popup_target.locator("#p1").inner_text()
                check(
                    "Popup Translate button translates the active fixture tab in place",
                    "【訳" in p1_popup,
                    p1_popup,
                )
                mock_state.translate_delay_ms = 0

                # Restore button toggles original / translated
                popup_page.locator("#restoreBtn").evaluate("el => el.click()")
                popup_target.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('Privacy-first browser translation')",
                    timeout=10000,
                )
                original_after_restore = popup_target.locator("#p1").inner_text()
                check(
                    "Popup Restore button toggles the page back to original text",
                    "【訳" not in original_after_restore
                    and "Privacy-first browser translation" in original_after_restore,
                    original_after_restore,
                )
                popup_page.locator("#restoreBtn").evaluate("el => el.click()")
                popup_target.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('【訳')",
                    timeout=10000,
                )
                check(
                    "Popup Restore button toggles cached translations back on",
                    "【訳" in popup_target.locator("#p1").inner_text(),
                    popup_target.locator("#p1").inner_text(),
                )

                # Language picker in the popup
                popup_page.locator("#langTrigger").evaluate("el => el.click()")
                popup_page.wait_for_function(
                    "() => document.getElementById('langMenu')?.hidden === false",
                    timeout=5000,
                )
                popup_page.locator('#langList .lang-option[data-id="de"]').evaluate("el => el.click()")
                deadline = time.time() + 5
                target_lang_de = None
                while time.time() < deadline:
                    target_lang_de = sw.evaluate(
                        "async () => (await self.LctBgSettings.getSettings()).targetLanguage"
                    )
                    if target_lang_de == "de":
                        break
                    popup_page.wait_for_timeout(100)
                label_de = popup_page.evaluate(
                    "() => document.getElementById('langTriggerLabel')?.textContent?.trim() || ''"
                )
                check(
                    "Popup language picker changes the target language and persists it",
                    target_lang_de == "de" and label_de == "German",
                    {"targetLanguage": target_lang_de, "label": label_de},
                )
                popup_page.locator("#langTrigger").evaluate("el => el.click()")
                popup_page.wait_for_function(
                    "() => document.getElementById('langMenu')?.hidden === false",
                    timeout=5000,
                )
                popup_page.locator('#langList .lang-option[data-id="ja"]').evaluate("el => el.click()")
                deadline = time.time() + 5
                while time.time() < deadline:
                    target_lang_ja = sw.evaluate(
                        "async () => (await self.LctBgSettings.getSettings()).targetLanguage"
                    )
                    if target_lang_ja == "ja":
                        break
                    popup_page.wait_for_timeout(100)

                # Cancel an in-flight translation from the popup
                popup_cancel = context.new_page()
                popup_cancel_url = f"{fixture_url}/page.html?case=popup-cancel"
                popup_cancel.goto(popup_cancel_url, wait_until="networkidle")
                cancel_info = sw.evaluate(
                    """async ({ targetUrl, popupTabId }) => {
                        const tabs = await chrome.tabs.query({});
                        const target = tabs.find(t => t.url === targetUrl);
                        const popup = tabs.find(t => t.id === popupTabId);
                        if (!target || !popup) return null;
                        if (popup.windowId !== target.windowId) {
                            await chrome.tabs.move(popup.id, { windowId: target.windowId, index: -1 });
                        }
                        await chrome.tabs.update(target.id, { active: true });
                        return { targetId: target.id };
                    }""",
                    {"targetUrl": popup_cancel_url, "popupTabId": popup_tab["id"] if popup_tab else None},
                )
                check("Popup cancel fixture tab isolated with the popup", bool(cancel_info), cancel_info)
                mock_state.translate_delay_ms = 1200
                popup_page.locator("#translateBtn").evaluate("el => el.click()")
                popup_page.wait_for_function(
                    "() => document.getElementById('cancelBtn')?.hidden === false",
                    timeout=10000,
                )
                popup_page.wait_for_timeout(200)
                popup_page.locator("#cancelBtn").evaluate("el => el.click()")
                popup_page.wait_for_function(
                    "() => document.getElementById('cancelBtn')?.hidden === true",
                    timeout=10000,
                )
                popup_cancel.wait_for_timeout(1600)
                cancelled_text = popup_cancel.locator("#p1").inner_text()
                cancelled_popup_state = popup_page.evaluate(
                    """() => ({
                        translateDisabled: document.getElementById('translateBtn')?.disabled === true,
                        cancelHidden: document.getElementById('cancelBtn')?.hidden === true
                    })"""
                )
                check(
                    "Popup Cancel stops an in-flight translation and leaves the page original",
                    "【訳" not in cancelled_text
                    and "Privacy-first browser translation" in cancelled_text
                    and cancelled_popup_state["translateDisabled"] is False
                    and cancelled_popup_state["cancelHidden"] is True,
                    {"p1": cancelled_text, "state": cancelled_popup_state},
                )
                mock_state.translate_delay_ms = 0
                popup_cancel.close()
                popup_target.close()
                popup_page.close()

                # -------------------------------------------------------------
                # E2E-8: Auto-translate (auto run, stop bar, dynamic content, never lists)
                # -------------------------------------------------------------
                print("8. Auto-translate (auto run / dynamic content / never-lists):")
                sw.evaluate(
                    """async () => self.LctBgSettings.saveSettings({
                        autoTranslatePages: true,
                        autoTranslateNeverLanguages: [],
                        autoTranslateNeverSites: [],
                        pageTranslationMode: 'replace',
                        targetLanguage: 'ja',
                        sourceLanguage: 'en',
                        cacheMode: 'off'
                    })"""
                )

                def open_auto_page(case_name: str):
                    page = context.new_page()
                    url = f"{fixture_url}/page.html?case={case_name}"
                    page.goto(url, wait_until="networkidle")
                    tab_id_for_auto = sw.evaluate(
                        """async (targetUrl) => {
                            const tabs = await chrome.tabs.query({});
                            const t = tabs.find(x => x.url === targetUrl);
                            return t ? t.id : null;
                        }""",
                        url,
                    )
                    sw.evaluate("(id) => self.LctBgContent.sendToContent(id, { type: 'PING' })", tab_id_for_auto)
                    return page, tab_id_for_auto

                # 8a. Auto run + stop bar + dynamic content
                mock_state.translate_delay_ms = 1000
                auto_page, _auto_tab = open_auto_page("auto-run")
                auto_page.wait_for_function(
                    """() => {
                        const el = document.getElementById('llm-translator-status');
                        const never = el?.querySelector('.ltw-never');
                        const stop = el?.querySelector('.ltw-stop');
                        return !!el && el.classList.contains('ltw-visible') && !!never && !never.hidden && !!stop;
                    }""",
                    timeout=15000,
                )
                auto_actions = auto_page.evaluate(
                    """() => ({
                        actionsHidden: document.querySelector('#llm-translator-status .ltw-actions')?.hidden,
                        neverHidden: document.querySelector('#llm-translator-status .ltw-never')?.hidden,
                        message: document.querySelector('#llm-translator-status .ltw-message')?.textContent || ''
                    })"""
                )
                check(
                    "Auto-translate starts on page load and shows Stop + Ignore site actions",
                    auto_actions["actionsHidden"] is False and auto_actions["neverHidden"] is False,
                    auto_actions,
                )
                auto_page.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('【訳')",
                    timeout=20000,
                )
                auto_p1 = auto_page.locator("#p1").inner_text()
                check(
                    "Auto-translate translates a declared English page to Japanese without a user click",
                    "【訳" in auto_p1,
                    auto_p1,
                )
                mock_state.translate_delay_ms = 0
                auto_page.evaluate(
                    """() => {
                        const p = document.createElement('p');
                        p.id = 'p3';
                        p.textContent = 'New paragraph injected after load.';
                        document.querySelector('main').appendChild(p);
                    }"""
                )
                auto_page.wait_for_function(
                    "() => (document.getElementById('p3')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                check(
                    "Auto-translate MutationObserver translates newly added content",
                    "【訳" in auto_page.locator("#p3").inner_text(),
                    auto_page.locator("#p3").inner_text(),
                )
                auto_page.close()

                # 8b. Ignore site button + exclusion on the next page load
                mock_state.translate_delay_ms = 1200
                auto_ignore, _auto_ignore_tab = open_auto_page("auto-ignore")
                auto_ignore.wait_for_function(
                    """() => {
                        const never = document.querySelector('#llm-translator-status .ltw-never');
                        return !!never && !never.hidden;
                    }""",
                    timeout=15000,
                )
                auto_ignore.locator("#llm-translator-status .ltw-never").click()
                deadline = time.time() + 8
                never_sites = []
                while time.time() < deadline:
                    never_sites = sw.evaluate(
                        "async () => (await self.LctBgSettings.getSettings()).autoTranslateNeverSites || []"
                    )
                    if "localhost" in never_sites:
                        break
                    auto_ignore.wait_for_timeout(100)
                auto_ignore.wait_for_timeout(1500)
                ignored_text = auto_ignore.locator("#p1").inner_text()
                check(
                    "Auto-translate Ignore site adds the hostname to never-sites and stops the run",
                    "localhost" in never_sites
                    and "【訳" not in ignored_text
                    and "Privacy-first browser translation" in ignored_text,
                    {"neverSites": never_sites, "p1": ignored_text},
                )
                mock_state.translate_delay_ms = 0
                auto_ignore.close()

                auto_excluded, _ = open_auto_page("auto-excluded")
                auto_excluded.wait_for_timeout(1200)
                excluded_text = auto_excluded.locator("#p1").inner_text()
                check(
                    "Auto-translate skips a site listed in never-sites",
                    "【訳" not in excluded_text and "Privacy-first browser translation" in excluded_text,
                    excluded_text,
                )
                auto_excluded.close()

                # 8c. Never-languages exclusion
                sw.evaluate(
                    "() => self.LctBgSettings.saveSettings({ autoTranslateNeverSites: [], autoTranslateNeverLanguages: ['en'] })"
                )
                auto_lang, _ = open_auto_page("auto-never-lang")
                auto_lang.wait_for_timeout(1200)
                never_lang_text = auto_lang.locator("#p1").inner_text()
                check(
                    "Auto-translate skips a page whose declared language is in never-languages",
                    "【訳" not in never_lang_text and "Privacy-first browser translation" in never_lang_text,
                    never_lang_text,
                )
                auto_lang.close()

                sw.evaluate(
                    """async () => self.LctBgSettings.saveSettings({
                        autoTranslateNeverLanguages: [],
                        autoTranslatePages: false
                    })"""
                )

                # -------------------------------------------------------------
                # E2E-9: Compose translation (textarea / contenteditable / exclusions)
                # -------------------------------------------------------------
                print("9. Compose translation (textarea / contenteditable / exclusions):")
                sw.evaluate(
                    """async () => self.LctBgSettings.saveSettings({
                        composeTranslationEnabled: true,
                        composeSourceLanguage: 'en',
                        composeTargetLanguage: 'ja',
                        cacheMode: 'off',
                        autoTranslatePages: false,
                        pageTranslationMode: 'replace'
                    })"""
                )
                compose_page = context.new_page()
                compose_url = f"{fixture_url}/compose.html?case=compose"
                compose_page.goto(compose_url, wait_until="networkidle")
                compose_tab = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    compose_url,
                )
                sw.evaluate("(id) => self.LctBgContent.sendToContent(id, { type: 'PING' })", compose_tab)
                compose_page.wait_for_selector("#llm-compose-ui", state="attached", timeout=10000)
                cdp_c = context.new_cdp_session(compose_page)
                cdp_c.send("DOM.enable")

                def compose_trigger_visible(nodes):
                    return next(
                        (
                            n
                            for n in nodes
                            if _node_attr(n, "id") == "trigger" and not _node_has_attr(n, "hidden")
                        ),
                        None,
                    )

                def compose_panel_with(needle: str):
                    def predicate(nodes):
                        panel = next((n for n in nodes if _node_attr(n, "id") == "panel"), None)
                        if not panel or _node_has_attr(panel, "hidden"):
                            return None
                        return panel if needle in _node_text(panel) else None

                    return predicate

                def compose_panel_text() -> str:
                    node = shadow_node(cdp_c, "llm-compose-ui", node_id="text")
                    return _node_text(node).strip() if node else ""

                def compose_find_button(labels: set[str]):
                    for node in shadow_host_nodes(cdp_c, "llm-compose-ui"):
                        if str(node.get("nodeName", "")).upper() == "BUTTON":
                            if _node_text(node).strip() in labels:
                                return node
                    return None

                # Textarea: preview -> replace -> undo
                original_draft = compose_page.input_value("#draft")
                compose_page.locator("#draft").click()
                trigger = wait_shadow(cdp_c, compose_page, "llm-compose-ui", compose_trigger_visible)
                check("Compose trigger appears when a textarea is focused", trigger is not None)
                cdp_click_node(compose_page, cdp_c, trigger)
                preview_panel = wait_shadow(
                    cdp_c, compose_page, "llm-compose-ui", compose_panel_with("【訳")
                )
                preview_draft = compose_panel_text()
                check(
                    "Compose preview shows the mock translation without changing the textarea",
                    preview_panel is not None
                    and "【訳" in preview_draft
                    and compose_page.input_value("#draft") == original_draft,
                    {"preview": preview_draft, "value": compose_page.input_value("#draft")},
                )
                replace_btn = wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    lambda nodes: compose_find_button({"置き換え", "Replace"}),
                )
                cdp_click_node(compose_page, cdp_c, replace_btn)
                compose_page.wait_for_function(
                    "(expected) => document.getElementById('draft').value === expected",
                    arg=preview_draft,
                    timeout=5000,
                )
                check(
                    "Compose Replace writes the translation into the textarea",
                    compose_page.input_value("#draft") == preview_draft,
                    compose_page.input_value("#draft"),
                )
                undo_btn = wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    lambda nodes: compose_find_button({"元に戻す", "Undo"}),
                )
                cdp_click_node(compose_page, cdp_c, undo_btn)
                compose_page.wait_for_function(
                    "(expected) => document.getElementById('draft').value === expected",
                    arg=original_draft,
                    timeout=5000,
                )
                check(
                    "Compose Undo restores the textarea's original draft",
                    compose_page.input_value("#draft") == original_draft,
                    compose_page.input_value("#draft"),
                )

                # Plain contenteditable: preview -> replace -> undo
                original_editable = compose_page.locator("#editable").inner_text().strip()
                compose_page.locator("#editable").click()
                trigger = wait_shadow(cdp_c, compose_page, "llm-compose-ui", compose_trigger_visible)
                cdp_click_node(compose_page, cdp_c, trigger)
                preview_panel = wait_shadow(
                    cdp_c, compose_page, "llm-compose-ui", compose_panel_with("【訳")
                )
                preview_editable = compose_panel_text()
                replace_btn = wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    lambda nodes: compose_find_button({"置き換え", "Replace"}),
                )
                cdp_click_node(compose_page, cdp_c, replace_btn)
                compose_page.wait_for_function(
                    "(expected) => (document.getElementById('editable').innerText || '').trim() === expected",
                    arg=preview_editable,
                    timeout=5000,
                )
                check(
                    "Compose Replace writes the translation into a plain contenteditable",
                    compose_page.locator("#editable").inner_text().strip() == preview_editable,
                    compose_page.locator("#editable").inner_text(),
                )
                undo_btn = wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    lambda nodes: compose_find_button({"元に戻す", "Undo"}),
                )
                cdp_click_node(compose_page, cdp_c, undo_btn)
                compose_page.wait_for_function(
                    "(expected) => (document.getElementById('editable').innerText || '').trim() === expected",
                    arg=original_editable,
                    timeout=5000,
                )
                check(
                    "Compose Undo restores the contenteditable original text",
                    compose_page.locator("#editable").inner_text().strip() == original_editable,
                    compose_page.locator("#editable").inner_text(),
                )

                # Formatted rich contenteditable: Replace refused, draft untouched
                rich_before = compose_page.locator("#rich").inner_text().strip()
                compose_page.locator("#rich").click()
                trigger = wait_shadow(cdp_c, compose_page, "llm-compose-ui", compose_trigger_visible)
                cdp_click_node(compose_page, cdp_c, trigger)
                preview_panel = wait_shadow(
                    cdp_c, compose_page, "llm-compose-ui", compose_panel_with("【訳")
                )
                replace_btn = wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    lambda nodes: compose_find_button({"置き換え", "Replace"}),
                )
                cdp_click_node(compose_page, cdp_c, replace_btn)
                error_panel = wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    compose_panel_with("cannot be replaced safely"),
                )
                check(
                    "Compose refuses to replace formatted rich text and leaves the draft intact",
                    error_panel is not None
                    and compose_page.locator("#rich").inner_text().strip() == rich_before,
                    {
                        "panel": _node_text(error_panel) if error_panel else None,
                        "draft": compose_page.locator("#rich").inner_text(),
                    },
                )
                compose_page.keyboard.press("Escape")
                wait_shadow(
                    cdp_c,
                    compose_page,
                    "llm-compose-ui",
                    lambda nodes: next(
                        (
                            n
                            for n in nodes
                            if _node_attr(n, "id") == "panel" and _node_has_attr(n, "hidden")
                        ),
                        None,
                    ),
                )

                # Excluded fields: trigger must stay hidden
                for selector, label in [
                    ("#secret", "Compose hides the trigger for a sensitive (password) textarea"),
                    ("#readonly", "Compose hides the trigger for a read-only textarea"),
                    ("#ignored", "Compose hides the trigger for translate=\"no\" fields"),
                    ("#empty", "Compose hides the trigger for an empty textarea"),
                    ("#plainInput", "Compose hides the trigger for an unsupported input element"),
                ]:
                    compose_page.locator(selector).click()
                    compose_page.wait_for_timeout(150)
                    trigger_node = shadow_node(cdp_c, "llm-compose-ui", node_id="trigger")
                    trigger_hidden = trigger_node is None or _node_has_attr(trigger_node, "hidden")
                    check(label, trigger_hidden, trigger_node.get("attributes") if trigger_node else None)

                compose_page.locator("#draft").click()
                trigger = wait_shadow(cdp_c, compose_page, "llm-compose-ui", compose_trigger_visible)
                check(
                    "Compose trigger appears again on a supported field after the exclusions",
                    trigger is not None,
                )
                cdp_c.detach()
                compose_page.close()
                sw.evaluate(
                    "() => self.LctBgSettings.saveSettings({ composeTranslationEnabled: false })"
                )
                # -------------------------------------------------------------
                # E2E-10: Translation cache & glossary end-to-end
                # -------------------------------------------------------------
                print("10. Cache & glossary (options UI + runtime behavior):")
                sw.evaluate(
                    """async () => {
                        await self.cacheClear();
                        await chrome.storage.local.remove(['glossary', 'glossaryMeta']);
                        self.LctBgGlossary.invalidateGlossary();
                        await self.LctBgSettings.saveSettings({
                            useGlossary: true,
                            cacheMode: 'off',
                            pageTranslationMode: 'replace',
                            targetLanguage: 'ja',
                            sourceLanguage: 'en',
                            autoTranslatePages: false
                        });
                        return { count: await self.cacheCount() };
                    }"""
                )

                # Glossary editor: add terms, save, reload, verify persistence
                opt_cache = context.new_page()
                opt_cache.goto(
                    f"chrome-extension://{ext_id}/options/options.html",
                    wait_until="domcontentloaded",
                )
                opt_cache.wait_for_function(
                    """() => (document.getElementById('glossaryStatusBadge')?.textContent || '').trim().length > 0
                        && (document.getElementById('glossaryRowsNote')?.textContent || '').trim().length > 0""",
                    timeout=15000,
                )
                opt_cache.click('a.nav-link[data-section="section-glossary"]')
                opt_cache.wait_for_selector("#glossarySettings", state="visible", timeout=10000)
                for source_term, target_term in [("Abort", "中止"), ("Offline", "オフライン")]:
                    opt_cache.fill("#newTermSource", source_term)
                    opt_cache.fill("#newTermTarget", target_term)
                    opt_cache.click("#addGlossaryTerm")
                opt_cache.wait_for_function(
                    "() => document.querySelectorAll('#glossaryRows .glossary-row').length === 2",
                    timeout=5000,
                )
                opt_cache.wait_for_function(
                    "() => document.getElementById('glossaryUnsavedHint')?.hidden === false",
                    timeout=5000,
                )
                opt_cache.click("#saveGlossary")
                opt_cache.wait_for_function(
                    "() => document.getElementById('glossaryUnsavedHint')?.hidden === true",
                    timeout=5000,
                )
                stored_glossary = sw.evaluate(
                    "async () => (await chrome.storage.local.get('glossary')).glossary || []"
                )
                check(
                    "Options glossary editor adds terms and saves them to storage",
                    ["Abort", "中止"] in stored_glossary and ["Offline", "オフライン"] in stored_glossary,
                    stored_glossary,
                )
                opt_cache.reload(wait_until="domcontentloaded")
                opt_cache.wait_for_function(
                    """() => (document.getElementById('glossaryStatusBadge')?.textContent || '').trim().length > 0
                        && (document.getElementById('glossaryRowsNote')?.textContent || '').trim().length > 0""",
                    timeout=15000,
                )
                opt_cache.click('a.nav-link[data-section="section-glossary"]')
                opt_cache.wait_for_selector("#glossarySettings", state="visible", timeout=10000)
                reloaded_rows = opt_cache.evaluate(
                    """() => Array.from(document.querySelectorAll('#glossaryRows .glossary-row')).map(r => {
                        const inputs = r.querySelectorAll('input');
                        return [inputs[0]?.value || '', inputs[1]?.value || ''];
                    })"""
                )
                check(
                    "Glossary terms persist after reloading the options page",
                    ["Abort", "中止"] in reloaded_rows and ["Offline", "オフライン"] in reloaded_rows,
                    reloaded_rows,
                )

                # Glossary runtime: whole-segment + prompt hints
                g_page = context.new_page()
                g_url = f"{fixture_url}/glossary.html?case=glossary"
                g_page.goto(g_url, wait_until="networkidle")
                g_tab = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    g_url,
                )
                prompts_before_g = len(mock_state.translate_prompts)
                req_before_g = mock_state.translate_requests
                sw.evaluate("(id) => self.LctBgContent.translatePageInTab(id)", g_tab)
                g_page.wait_for_function(
                    "() => document.getElementById('g-title')?.textContent === '中止'",
                    timeout=15000,
                )
                g_page.wait_for_function(
                    """() => (document.getElementById('g-p1')?.textContent || '').includes('【訳')
                        && (document.getElementById('g-p2')?.textContent || '').includes('【訳')""",
                    timeout=15000,
                )
                g_title = g_page.locator("#g-title").inner_text()
                g_prompts = mock_state.translate_prompts[prompts_before_g:]
                check(
                    "Glossary whole-segment match replaces a standalone term without the model",
                    g_title.strip() == "中止" and "【訳" not in g_title,
                    g_title,
                )
                check(
                    "Glossary hints are injected into the prompt for partial matches",
                    any(
                        "[Glossary]" in prompt
                        and '"Abort" => "中止"' in prompt
                        and '"Offline" => "オフライン"' in prompt
                        for prompt in g_prompts
                    ),
                    [prompt[:500] for prompt in g_prompts],
                )
                check(
                    "Glossary page translation sends one model batch for the remaining text",
                    mock_state.translate_requests - req_before_g == 1,
                    {"delta": mock_state.translate_requests - req_before_g},
                )
                g_page.close()

                # Switch cache mode to persistent through the Options UI
                opt_cache.bring_to_front()
                opt_cache.click('a.nav-link[data-section="section-cache"]')
                opt_cache.wait_for_selector("#cacheModeTrigger", state="visible", timeout=10000)
                opt_cache.click("#cacheModeTrigger")
                opt_cache.wait_for_function(
                    "() => document.getElementById('cacheModeMenu')?.hidden === false",
                    timeout=5000,
                )
                persistent_option = opt_cache.locator('#cacheModeList .lang-option[data-id="persistent"]')
                persistent_class = persistent_option.get_attribute("class") or ""
                persistent_available = persistent_option.count() == 1 and "disabled" not in persistent_class
                if persistent_available:
                    persistent_option.click()
                    opt_cache.click("#saveSettings")
                    deadline = time.time() + 5
                    cache_mode_value = None
                    while time.time() < deadline:
                        cache_mode_value = sw.evaluate(
                            "async () => (await self.LctBgSettings.getSettings()).cacheMode"
                        )
                        if cache_mode_value == "persistent":
                            break
                        opt_cache.wait_for_timeout(100)
                else:
                    cache_mode_value = None
                check(
                    "Options cache selector offers and persists the persistent cache mode",
                    persistent_available and cache_mode_value == "persistent",
                    {"available": persistent_available, "class": persistent_class, "mode": cache_mode_value},
                )

                # Persistent cache: dedupe within one batch, hit across pages
                cache_page = context.new_page()
                cache_url = f"{fixture_url}/cache.html?case=cache1"
                cache_page.goto(cache_url, wait_until="networkidle")
                cache_tab = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    cache_url,
                )
                prompts_before_cache = len(mock_state.translate_prompts)
                req_before_cache = mock_state.translate_requests
                sw.evaluate("(id) => self.LctBgContent.translatePageInTab(id)", cache_tab)
                cache_page.wait_for_function(
                    """() => ['c-title', 'c-p1', 'c-p2'].every(id => {
                        const el = document.getElementById(id);
                        return el && (el.textContent || '').includes('【訳');
                    })""",
                    timeout=15000,
                )
                cache_delta = mock_state.translate_requests - req_before_cache
                cache_prompts = mock_state.translate_prompts[prompts_before_cache:]
                cache_stats_after = sw.evaluate(
                    "async () => await self.cacheStats({ persistent: true })"
                )
                check(
                    "Page translation dedupes identical segments into one model request",
                    cache_delta == 1
                    and len(cache_prompts) == 1
                    and cache_prompts[0].count("Repeated paragraph for cache validation.") == 1,
                    {"delta": cache_delta, "prompts": [p[:400] for p in cache_prompts]},
                )
                check(
                    "Adaptive cache keeps first-hit translations in memory only",
                    cache_stats_after["storedCount"] == 0
                    and cache_stats_after["memCount"] == 2,
                    cache_stats_after,
                )
                cache_page.close()

                cache_page2 = context.new_page()
                cache_url2 = f"{fixture_url}/cache.html?case=cache2"
                cache_page2.goto(cache_url2, wait_until="networkidle")
                cache_tab2 = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    cache_url2,
                )
                req_before_hit = mock_state.translate_requests
                prompts_before_hit = len(mock_state.translate_prompts)
                sw.evaluate("(id) => self.LctBgContent.translatePageInTab(id)", cache_tab2)
                cache_page2.wait_for_function(
                    "() => (document.getElementById('c-p1')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                check(
                    "Reloading the same page text reuses the cache without a model call",
                    mock_state.translate_requests == req_before_hit
                    and len(mock_state.translate_prompts) == prompts_before_hit,
                    {
                        "delta": mock_state.translate_requests - req_before_hit,
                        "prompts_delta": len(mock_state.translate_prompts) - prompts_before_hit,
                    },
                )
                promoted_stats = sw.evaluate(
                    "async () => { await self.cacheFlushMeta(); return await self.cacheStats({ persistent: true }); }"
                )
                check(
                    "Second-hit translations auto-promote to persistent storage",
                    promoted_stats["storedCount"] == 2
                    and promoted_stats["sessionPromotions"] == 2,
                    promoted_stats,
                )
                cache_page2.close()

                # Cache browser UI: list, filter, +Glossary quick-fix, single delete
                opt_cache.bring_to_front()
                opt_cache.click("#toggleCacheBrowser")
                opt_cache.wait_for_selector("#cacheBrowser", state="visible", timeout=5000)
                opt_cache.wait_for_function(
                    "() => document.querySelectorAll('#cacheBrowserList .cache-entry').length === 2",
                    timeout=10000,
                )
                opt_cache.click("#refreshCacheList")
                opt_cache.wait_for_function(
                    """() => document.getElementById('cacheStatStored')?.textContent === '2'
                        && document.getElementById('cacheStatPromoted')?.textContent === '2'""",
                    timeout=5000,
                )
                cache_stats_bar = opt_cache.evaluate(
                    """() => ({
                        label: document.getElementById('cacheStatStoredLabel')?.textContent || '',
                        stored: document.getElementById('cacheStatStored')?.textContent || '',
                        hits: document.getElementById('cacheStatHits')?.textContent || '',
                        promoted: document.getElementById('cacheStatPromoted')?.textContent || ''
                    })"""
                )
                check(
                    "Cache stats bar reflects stored entries, hit rate and promotions",
                    cache_stats_bar["stored"] == "2"
                    and cache_stats_bar["promoted"] == "2"
                    and cache_stats_bar["hits"].startswith("2")
                    and "(50%)" in cache_stats_bar["hits"]
                    and cache_stats_bar["label"].strip() != "",
                    cache_stats_bar,
                )
                entries_text = opt_cache.evaluate(
                    """() => Array.from(document.querySelectorAll('#cacheBrowserList .cache-entry')).map(r => ({
                        orig: r.querySelector('.cache-entry-orig')?.textContent || '',
                        trans: r.querySelector('.cache-entry-trans')?.textContent || ''
                    }))"""
                )
                check(
                    "Options cache browser lists stored translations with source and translation",
                    len(entries_text) == 2
                    and any("Cache heading sample text" in e["orig"] for e in entries_text)
                    and any("Repeated paragraph for cache validation." in e["orig"] for e in entries_text)
                    and all("【訳" in e["trans"] for e in entries_text),
                    entries_text,
                )
                opt_cache.fill("#cacheSearchInput", "Repeated")
                opt_cache.wait_for_function(
                    "() => document.querySelectorAll('#cacheBrowserList .cache-entry').length === 1",
                    timeout=5000,
                )
                filtered_orig = opt_cache.locator("#cacheBrowserList .cache-entry-orig").first.inner_text()
                check(
                    "Cache browser search filters entries by source text",
                    "Repeated paragraph" in filtered_orig,
                    filtered_orig,
                )
                opt_cache.fill("#cacheSearchInput", "")
                opt_cache.wait_for_function(
                    "() => document.querySelectorAll('#cacheBrowserList .cache-entry').length === 2",
                    timeout=5000,
                )

                row = opt_cache.locator(
                    "#cacheBrowserList .cache-entry",
                    has_text="Repeated paragraph for cache validation.",
                )
                row.locator(".cache-entry-glossary").click()
                gloss_form = opt_cache.locator("#cacheBrowserList .cache-glossary-form")
                gloss_form.wait_for(state="visible", timeout=5000)
                gloss_inputs = gloss_form.locator(".cache-glossary-input")
                quickfix_source = gloss_inputs.nth(0).input_value()
                gloss_inputs.nth(1).fill("キャッシュ段落")
                gloss_form.locator(".primary-btn").click()
                opt_cache.wait_for_function(
                    "() => document.querySelectorAll('#cacheBrowserList .cache-entry').length === 1",
                    timeout=8000,
                )
                deadline = time.time() + 5
                count_after_quickfix = None
                while time.time() < deadline:
                    count_after_quickfix = sw.evaluate("async () => await self.cacheCount()")
                    if count_after_quickfix == 1:
                        break
                    opt_cache.wait_for_timeout(100)
                stored_glossary2 = sw.evaluate(
                    "async () => (await chrome.storage.local.get('glossary')).glossary || []"
                )
                editor_row_count = opt_cache.evaluate(
                    "() => document.querySelectorAll('#glossaryRows .glossary-row').length"
                )
                check(
                    "Cache browser +Glossary quick-fix adds the term and drops only that cache entry",
                    quickfix_source == "Repeated paragraph for cache validation."
                    and count_after_quickfix == 1
                    and ["Repeated paragraph for cache validation.", "キャッシュ段落"] in stored_glossary2
                    and editor_row_count == 3,
                    {
                        "prefill": quickfix_source,
                        "cacheCount": count_after_quickfix,
                        "glossary": stored_glossary2,
                        "editorRows": editor_row_count,
                    },
                )

                opt_cache.locator("#cacheBrowserList .cache-entry-delete").first.click()
                deadline = time.time() + 5
                count_after_del = None
                while time.time() < deadline:
                    count_after_del = sw.evaluate("async () => await self.cacheCount()")
                    if count_after_del == 0:
                        break
                    opt_cache.wait_for_timeout(100)
                opt_cache.wait_for_function(
                    "() => document.querySelectorAll('#cacheBrowserList .cache-entry').length === 0",
                    timeout=8000,
                )
                empty_state = opt_cache.locator("#cacheBrowserList .cache-browser-empty").inner_text()
                check(
                    "Deleting a single cache entry removes it from the browser and storage",
                    count_after_del == 0 and empty_state.strip() != "",
                    {"cacheCount": count_after_del, "empty": empty_state},
                )

                # Clear cache confirmation flow (cancel keeps entries, confirm wipes)
                clear_page = context.new_page()
                clear_url = f"{fixture_url}/page.html?case=cache-clear"
                clear_page.goto(clear_url, wait_until="networkidle")
                clear_tab = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    clear_url,
                )
                sw.evaluate("(id) => self.LctBgContent.translatePageInTab(id)", clear_tab)
                clear_page.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                clear_page.close()

                # Adaptive admission promotes a repeated translation to persistent storage.
                clear_page2 = context.new_page()
                clear_url2 = f"{fixture_url}/page.html?case=cache-clear2"
                clear_page2.goto(clear_url2, wait_until="networkidle")
                clear_tab2 = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    clear_url2,
                )
                sw.evaluate("(id) => self.LctBgContent.translatePageInTab(id)", clear_tab2)
                clear_page2.wait_for_function(
                    "() => (document.getElementById('p1')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                count_before_clear = sw.evaluate(
                    "async () => { await self.cacheFlushMeta(); return await self.cacheCount(); }"
                )
                check("Cache promotes repeated translations before the clear-cache confirmation flow", count_before_clear == 3, count_before_clear)
                clear_page2.close()

                opt_cache.bring_to_front()
                opt_cache.click("#refreshCacheList")
                opt_cache.wait_for_function(
                    "(expected) => (document.getElementById('cacheCount')?.textContent || '').trim() === expected",
                    arg=str(count_before_clear),
                    timeout=5000,
                )
                opt_cache.click("#clearCache")
                opt_cache.wait_for_function(
                    "() => document.getElementById('confirmDialog')?.open === true",
                    timeout=5000,
                )
                dialog_title = opt_cache.locator("#confirmDialogTitle").inner_text()
                opt_cache.click("#confirmDialogCancel")
                opt_cache.wait_for_function(
                    "() => document.getElementById('confirmDialog')?.open === false",
                    timeout=5000,
                )
                count_after_cancel = sw.evaluate("async () => await self.cacheCount()")
                check(
                    "Clear cache confirmation can be cancelled without dropping entries",
                    count_after_cancel == count_before_clear and dialog_title.strip() != "",
                    {"count": count_after_cancel, "title": dialog_title},
                )
                opt_cache.click("#clearCache")
                opt_cache.wait_for_function(
                    "() => document.getElementById('confirmDialog')?.open === true",
                    timeout=5000,
                )
                opt_cache.click("#confirmDialogConfirm")
                opt_cache.wait_for_function(
                    "() => document.getElementById('confirmDialog')?.open === false",
                    timeout=5000,
                )
                deadline = time.time() + 5
                count_after_clear = None
                while time.time() < deadline:
                    count_after_clear = sw.evaluate("async () => await self.cacheCount()")
                    if count_after_clear == 0:
                        break
                    opt_cache.wait_for_timeout(100)
                opt_cache.wait_for_function(
                    "() => (document.getElementById('cacheCount')?.textContent || '').trim() === '0'",
                    timeout=5000,
                )
                check(
                    "Confirming Clear cache removes all entries and updates the UI count",
                    count_after_clear == 0,
                    count_after_clear,
                )
                opt_cache.close()
                sw.evaluate(
                    """async () => {
                        await self.cacheClear();
                        await chrome.storage.local.remove(['glossary', 'glossaryMeta']);
                        self.LctBgGlossary.invalidateGlossary();
                        await self.LctBgSettings.saveSettings({ cacheMode: 'off', useGlossary: false });
                    }"""
                )

                # -------------------------------------------------------------
                # E2E-11: Hover paragraph translation & selection translation
                # -------------------------------------------------------------
                print("11. Hover & selection translation:")
                sw.evaluate(
                    """async () => self.LctBgSettings.saveSettings({
                        floatingButton: true,
                        hoverTranslateEnabled: true,
                        hoverTranslateKey: 'Control',
                        targetLanguage: 'ja',
                        sourceLanguage: 'en',
                        pageTranslationMode: 'replace',
                        cacheMode: 'off',
                        autoTranslatePages: false
                    })"""
                )
                sel_page = context.new_page()
                sel_url = f"{fixture_url}/selection.html?case=selection"
                sel_page.goto(sel_url, wait_until="networkidle")
                sel_tab = sw.evaluate(
                    """async (targetUrl) => {
                        const tabs = await chrome.tabs.query({});
                        const t = tabs.find(x => x.url === targetUrl);
                        return t ? t.id : null;
                    }""",
                    sel_url,
                )
                sw.evaluate("(id) => self.LctBgContent.sendToContent(id, { type: 'PING' })", sel_tab)
                sel_page.wait_for_timeout(350)

                # Hover: move over paragraph, tap Ctrl -> bilingual box appears
                hover_box = sel_page.locator("#s-hover").bounding_box()
                hover_x = hover_box["x"] + hover_box["width"] / 2
                hover_y = hover_box["y"] + hover_box["height"] / 2
                sel_page.mouse.move(hover_x, hover_y)
                sel_page.keyboard.down("Control")
                sel_page.keyboard.up("Control")
                sel_page.wait_for_function(
                    """() => (document.querySelector('#s-hover .lct-hover-translation')?.textContent || '').includes('【訳')""",
                    timeout=10000,
                )
                hover_text = sel_page.locator("#s-hover").inner_text()
                check(
                    "Hovering a paragraph and tapping Ctrl inserts a bilingual translation below it",
                    "【訳" in sel_page.locator("#s-hover .lct-hover-translation").inner_text()
                    and "This paragraph is meant for hover translation." in hover_text,
                    hover_text,
                )
                sel_page.mouse.move(hover_x, hover_y)
                sel_page.keyboard.down("Control")
                sel_page.keyboard.up("Control")
                sel_page.wait_for_function(
                    "() => !document.querySelector('#s-hover .lct-hover-translation')",
                    timeout=10000,
                )
                check(
                    "Tapping Ctrl again toggles the hover translation off",
                    sel_page.locator("#s-hover .lct-hover-translation").count() == 0,
                )
                sel_page.mouse.move(hover_x, hover_y)
                sel_page.keyboard.down("Control")
                sel_page.keyboard.up("Control")
                sel_page.wait_for_function(
                    """() => (document.querySelector('#s-hover .lct-hover-translation')?.textContent || '').includes('【訳')""",
                    timeout=10000,
                )
                sel_page.keyboard.press("Escape")
                sel_page.wait_for_function(
                    "() => document.querySelectorAll('.lct-hover-translation').length === 0",
                    timeout=10000,
                )
                check(
                    "Escape clears hover translations from the page",
                    sel_page.locator(".lct-hover-translation").count() == 0,
                )

                # Floating button: select paragraph -> button appears -> click translates in place
                sel_page.evaluate(
                    """() => {
                        const p = document.getElementById('s-select');
                        const range = document.createRange();
                        range.selectNodeContents(p);
                        const sel = window.getSelection();
                        sel.removeAllRanges();
                        sel.addRange(range);
                        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                    }"""
                )
                sel_page.wait_for_selector("#llm-translator-float-btn", state="visible", timeout=5000)
                check(
                    "Floating translate button appears for an English paragraph selection",
                    sel_page.locator("#llm-translator-float-btn").is_visible(),
                )
                sel_page.locator("#llm-translator-float-btn").click()
                sel_page.wait_for_function(
                    "() => (document.getElementById('s-select')?.textContent || '').includes('【訳')",
                    timeout=10000,
                )
                sel_text = sel_page.locator("#s-select").inner_text()
                check(
                    "Floating translate button translates the selected paragraph text in place",
                    "【訳" in sel_text,
                    sel_text,
                )

                # Input selection falls back to the translated-result popup
                sel_page.evaluate(
                    """() => {
                        window.getSelection().removeAllRanges();
                        const el = document.getElementById('s-input');
                        el.focus();
                        el.select();
                    }"""
                )
                sw.evaluate("(id) => self.LctBgContent.translateSelectionInTab(id)", sel_tab)
                sel_page.wait_for_selector("#llm-translator-selection-popup", state="visible", timeout=10000)
                popup_body = sel_page.locator("#llm-translator-selection-popup .ltsp-body").inner_text()
                input_value = sel_page.input_value("#s-input")
                check(
                    "Selection inside an input shows the translated result popup and leaves the field intact",
                    "【訳" in popup_body and input_value == "Input field selection text",
                    {"popup": popup_body, "input": input_value},
                )
                sel_page.locator("#llm-translator-selection-popup .ltsp-close").click()
                sel_page.wait_for_function(
                    """() => {
                        const p = document.getElementById('llm-translator-selection-popup');
                        return !p || p.hidden || p.style.display === 'none';
                    }""",
                    timeout=5000,
                )
                check(
                    "Closing the selection result popup hides it",
                    sel_page.evaluate(
                        """() => {
                            const p = document.getElementById('llm-translator-selection-popup');
                            return !p || p.hidden || p.style.display === 'none';
                        }"""
                    ),
                )

                # Nothing selected -> toast
                sel_page.evaluate(
                    """() => {
                        const el = document.getElementById('s-input');
                        el.setSelectionRange(0, 0);
                        el.blur();
                        window.getSelection().removeAllRanges();
                    }"""
                )
                sw.evaluate("(id) => self.LctBgContent.translateSelectionInTab(id)", sel_tab)
                sel_page.wait_for_function(
                    """() => (document.querySelector('#llm-translator-status .ltw-message')?.textContent || '').includes('No text selected')""",
                    timeout=10000,
                )
                check(
                    "Selection translation with nothing selected shows the No text selected toast",
                    "No text selected" in sel_page.locator("#llm-translator-status .ltw-message").inner_text(),
                )
                sel_page.close()
                sw.evaluate(
                    """async () => self.LctBgSettings.saveSettings({
                        floatingButton: false, hoverTranslateEnabled: false
                    })"""
                )

                # -------------------------------------------------------------
                # E2E-12: Provider auto-detect / Ollama path & error handling
                # -------------------------------------------------------------
                print("12. Providers & errors (auto-detect / Ollama / failure recovery / 501 vision):")
                sw.evaluate(
                    """async (llmUrl) => self.LctBgSettings.saveSettings({
                        provider: 'auto',
                        ollamaUrl: llmUrl,
                        lmstudioUrl: llmUrl,
                        selectedModel: 'mock-ollama-model',
                        requestFormat: 'default',
                        sourceLanguage: 'en',
                        targetLanguage: 'ja',
                        cacheMode: 'off',
                        useGlossary: false,
                        autoTranslatePages: false,
                        pageTranslationMode: 'replace'
                    })""",
                    llm_url,
                )
                tr2 = context.new_page()
                tr2.goto(
                    f"chrome-extension://{ext_id}/translator/translator.html",
                    wait_until="domcontentloaded",
                )
                tr2.wait_for_selector("#sourceText", timeout=10000)
                tr2.wait_for_function(
                    "() => (document.getElementById('modelName')?.textContent || '').includes('mock-ollama-model')",
                    timeout=10000,
                )
                tr2.fill("#sourceText", "Hello via Ollama auto detection.")
                ollama_before = mock_state.ollama_requests
                lm_before = mock_state.translate_requests
                tr2.click("#translateBtn")
                tr2.wait_for_function(
                    "() => (document.getElementById('targetOutput')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                tr2_out = tr2.locator("#targetOutput").inner_text()
                check(
                    "Provider auto-detect routes an Ollama-only model through /api/generate",
                    "【訳" in tr2_out
                    and mock_state.ollama_requests > ollama_before
                    and mock_state.translate_requests == lm_before,
                    {
                        "out": tr2_out,
                        "ollama_delta": mock_state.ollama_requests - ollama_before,
                        "lm_delta": mock_state.translate_requests - lm_before,
                    },
                )

                mock_state.fail_translate = True
                tr2.fill("#sourceText", "This request should fail with HTTP 500.")
                tr2.click("#translateBtn")
                tr2.wait_for_function(
                    "() => (document.getElementById('targetOutput')?.textContent || '').includes('500')",
                    timeout=15000,
                )
                err_out = tr2.locator("#targetOutput").inner_text()
                err_state = tr2.evaluate(
                    """() => ({
                        copyHidden: document.getElementById('copyBtn')?.hidden === true,
                        loadingHidden: document.querySelector('#translateBtn .btn-loading')?.hidden === true,
                        cancelHidden: document.getElementById('cancelBtn')?.hidden === true
                    })"""
                )
                check(
                    "Translation server error surfaces in the translator page without a stuck loading state",
                    "500" in err_out
                    and err_state["copyHidden"]
                    and err_state["loadingHidden"]
                    and err_state["cancelHidden"],
                    {"output": err_out, "state": err_state},
                )
                mock_state.fail_translate = False
                tr2.fill("#sourceText", "Recovered after the failure.")
                tr2.click("#translateBtn")
                tr2.wait_for_function(
                    "() => (document.getElementById('targetOutput')?.textContent || '').includes('【訳')",
                    timeout=15000,
                )
                check(
                    "Translator page recovers and succeeds after the server error is cleared",
                    "【訳" in tr2.locator("#targetOutput").inner_text(),
                    tr2.locator("#targetOutput").inner_text(),
                )
                tr2.close()

                # Vision 501 from the OCR model -> friendly image-input error on the PDF page
                sw.evaluate(
                    """async (llmUrl) => self.LctBgSettings.saveSettings({
                        provider: 'lmstudio',
                        lmstudioUrl: llmUrl,
                        pdfOcrEnabled: true,
                        pdfOcrModel: 'mock-dots-ocr',
                        pdfOcrProfile: 'paddle-spotting',
                        pdfOcrMaxEdge: 'auto'
                    })""",
                    llm_url,
                )
                ocr_before_501 = mock_state.ocr_requests
                mock_state.fail_ocr = True
                mock_state.fail_ocr_status = 501
                pdf501 = context.new_page()
                pdf501.goto(
                    f"chrome-extension://{ext_id}/pdf/viewer.html",
                    wait_until="domcontentloaded",
                )
                load_pdf_in_viewer(pdf501, scanned_pdf_path)
                pdf501.wait_for_function(
                    """() => (document.getElementById('pdfBanner')?.textContent || '').includes('does not accept image input')""",
                    timeout=25000,
                )
                banner_501 = pdf501.evaluate("() => document.getElementById('pdfBanner')?.textContent || ''")
                state_501 = pdf501.evaluate("() => document.querySelector('.pdf-page')?.dataset.ocr || ''")
                check(
                    "Vision 501 from the OCR model is reported as an image-input error on the PDF page",
                    "does not accept image input" in banner_501
                    and state_501 == "failed"
                    and mock_state.ocr_requests == ocr_before_501 + 1,
                    {
                        "banner": banner_501,
                        "state": state_501,
                        "ocr_delta": mock_state.ocr_requests - ocr_before_501,
                    },
                )
                mock_state.fail_ocr = False
                mock_state.fail_ocr_status = 500
                pdf501.close()

                sw.evaluate(
                    """async (llmUrl) => self.LctBgSettings.saveSettings({
                        provider: 'lmstudio',
                        lmstudioUrl: llmUrl,
                        selectedModel: 'mock-translate-model',
                        pdfOcrProfile: 'dots-json',
                        floatingButton: false,
                        hoverTranslateEnabled: false,
                        composeTranslationEnabled: false
                    })""",
                    llm_url,
                )

                # -------------------------------------------------------------
                # E2E-13: PDF navigation, search, zoom, theme, sidebar & exports
                # -------------------------------------------------------------
                print("13. PDF navigation, search, sidebar and exports:")
                sw.evaluate(
                    """async (llmUrl) => self.LctBgSettings.saveSettings({
                        provider: 'lmstudio',
                        lmstudioUrl: llmUrl,
                        selectedModel: 'mock-translate-model',
                        sourceLanguage: 'en',
                        targetLanguage: 'ja',
                        cacheMode: 'off',
                        useGlossary: false,
                        pageTranslationMode: 'replace'
                    })""",
                    llm_url,
                )
                pdf_nav = context.new_page()
                pdf_nav_errors = []
                pdf_nav.on("pageerror", lambda err: pdf_nav_errors.append(str(err)))
                pdf_nav.goto(
                    f"chrome-extension://{ext_id}/pdf/viewer.html",
                    wait_until="domcontentloaded",
                )
                load_pdf_in_viewer(pdf_nav, multi_pdf_path)
                pdf_nav.wait_for_function(
                    """() => document.querySelectorAll('.pdf-para-translation[data-state="done"]').length >= 4""",
                    timeout=20000,
                )
                pdf_nav.click('button[data-mode="overlay"]')
                page_total = pdf_nav.locator("#pdfPageTotal").inner_text().strip()
                check(
                    "Two-page PDF exposes the page navigation with total 2",
                    page_total == "/ 2",
                    page_total,
                )

                def wait_stable_page(expected: str, timeout_s: float = 6.0) -> str:
                    # goToPage uses smooth scrolling; the scroll listener can briefly
                    # write the previous anchor back into the input. Wait until the
                    # page number stays at the expected value.
                    deadline = time.time() + timeout_s
                    stable_since = None
                    last = ""
                    while time.time() < deadline:
                        value = pdf_nav.input_value("#pdfPageInput")
                        if value == expected:
                            if stable_since is None:
                                stable_since = time.time()
                            elif time.time() - stable_since >= 0.4:
                                return value
                        else:
                            stable_since = None
                        last = value
                        pdf_nav.wait_for_timeout(50)
                    return last

                # Page navigation buttons + jump input
                pdf_nav.click("#pdfPageNext")
                next_page = wait_stable_page("2")
                pdf_nav.click("#pdfPagePrev")
                prev_page = wait_stable_page("1")
                pdf_nav.fill("#pdfPageInput", "2")
                pdf_nav.press("#pdfPageInput", "Enter")
                jumped_page = wait_stable_page("2")
                check(
                    "PDF page navigation moves next/prev and jumps via the page input",
                    next_page == "2" and prev_page == "1" and jumped_page == "2",
                    {"next": next_page, "prev": prev_page, "jump": jumped_page},
                )
                pdf_nav.click("#pdfPagePrev")
                wait_stable_page("1")

                # Zoom
                zoom_start = pdf_nav.locator("#zoomLabel").inner_text().strip()
                pdf_nav.click("#zoomIn")
                zoom_in = pdf_nav.locator("#zoomLabel").inner_text().strip()
                pdf_nav.click("#zoomOut")
                zoom_out = pdf_nav.locator("#zoomLabel").inner_text().strip()
                check(
                    "PDF zoom controls change and restore the zoom label",
                    zoom_start.endswith("%")
                    and zoom_in != zoom_start
                    and zoom_out == zoom_start,
                    {"start": zoom_start, "in": zoom_in, "out": zoom_out},
                )

                # Theme toggle
                theme_start = pdf_nav.evaluate("() => document.documentElement.dataset.theme")
                pdf_nav.click("#themeToggle")
                theme_toggled = pdf_nav.evaluate("() => document.documentElement.dataset.theme")
                pdf_nav.click("#themeToggle")
                theme_back = pdf_nav.evaluate("() => document.documentElement.dataset.theme")
                check(
                    "PDF theme toggle switches between light and dark and back",
                    theme_start != theme_toggled and theme_back == theme_start,
                    {"start": theme_start, "toggled": theme_toggled, "back": theme_back},
                )

                # Sidebar with thumbnails; clicking page 2 navigates
                pdf_nav.click("#pdfSidebarToggle")
                pdf_nav.wait_for_selector("#pdfSidebar", state="visible", timeout=5000)
                pdf_nav.wait_for_function(
                    "() => document.querySelectorAll('#pdfThumbPanel .pdf-thumb-item').length === 2",
                    timeout=10000,
                )
                thumb_count = pdf_nav.locator("#pdfThumbPanel .pdf-thumb-item").count()
                pdf_nav.locator('#pdfThumbPanel .pdf-thumb-item[data-page="2"]').click()
                thumb_page = wait_stable_page("2")
                pdf_nav.click("#pdfSidebarClose")
                pdf_nav.wait_for_selector("#pdfSidebar", state="hidden", timeout=5000)
                check(
                    "PDF sidebar opens with 2 page thumbnails and clicking page 2 navigates",
                    thumb_count == 2 and thumb_page == "2",
                    {"thumbs": thumb_count, "page": thumb_page},
                )

                # Search across the pages
                pdf_nav.click("#pdfSearchToggle")
                pdf_nav.wait_for_selector("#pdfSearchBar", state="visible", timeout=5000)
                pdf_nav.fill("#pdfSearchInput", "alpha")
                pdf_nav.wait_for_function(
                    "() => (document.getElementById('pdfSearchCount')?.textContent || '').trim() === '1 / 1'",
                    timeout=5000,
                )
                search_count = pdf_nav.locator("#pdfSearchCount").inner_text().strip()
                active_matches = pdf_nav.locator(".pdf-para.pdf-search-active").count()
                pdf_nav.click("#pdfSearchClose")
                pdf_nav.wait_for_selector("#pdfSearchBar", state="hidden", timeout=5000)
                check(
                    "PDF search finds a paragraph, highlights it, and closes cleanly",
                    search_count == "1 / 1" and active_matches >= 1,
                    {"count": search_count, "active": active_matches},
                )

                # TXT export (overlay mode -> translated text)
                with pdf_nav.expect_download(timeout=30000) as txt_dl_info:
                    pdf_nav.click("#pdfExportTxtBtn")
                txt_dl = txt_dl_info.value
                txt_export_path = tmp_dir / "export.txt"
                txt_dl.save_as(str(txt_export_path))
                txt_content = txt_export_path.read_text(encoding="utf-8")
                check(
                    "TXT export downloads both pages in overlay mode with translations",
                    txt_dl.suggested_filename.endswith(".txt")
                    and "--- ページ 1 ---" in txt_content
                    and "--- ページ 2 ---" in txt_content
                    and "【訳" in txt_content,
                    {"name": txt_dl.suggested_filename, "sample": txt_content[:300]},
                )

                # Translated PDF export (image per page)
                with pdf_nav.expect_download(timeout=60000) as pdf_dl_info:
                    pdf_nav.click("#pdfExportBtn")
                pdf_dl = pdf_dl_info.value
                exported_pdf_path = tmp_dir / "export.pdf"
                pdf_dl.save_as(str(exported_pdf_path))
                exported_pdf = exported_pdf_path.read_bytes()
                image_objs = exported_pdf.count(b"/Subtype /Image")
                check(
                    "Translated PDF export downloads a 2-page image-based PDF",
                    pdf_dl.suggested_filename.endswith(".pdf")
                    and exported_pdf.startswith(b"%PDF-1.4")
                    and image_objs >= 2,
                    {
                        "name": pdf_dl.suggested_filename,
                        "size": len(exported_pdf),
                        "images": image_objs,
                    },
                )
                check(
                    "No page errors during PDF navigation/export checks",
                    len(pdf_nav_errors) == 0,
                    pdf_nav_errors,
                )
                pdf_nav.close()

                # -------------------------------------------------------------
                # E2E-14: Gmail mail-banner translation (mocked Gmail origin)
                # -------------------------------------------------------------
                print("14. Gmail mail-banner translation:")
                sw.evaluate(
                    """async (llmUrl) => self.LctBgSettings.saveSettings({
                        provider: 'lmstudio',
                        lmstudioUrl: llmUrl,
                        selectedModel: 'mock-translate-model',
                        sourceLanguage: 'en',
                        targetLanguage: 'ja',
                        cacheMode: 'off',
                        useGlossary: false,
                        mailBannerEnabled: true
                    })""",
                    llm_url,
                )
                mail_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Fake Gmail</title></head>
<body>
  <div role="main">
    <div class="a3s" data-message-id="msg-1" dir="auto">Hello, this is the email body and it is meant for our translation test with your local model. Please let us know when you have all the details and we will review that for you.</div>
  </div>
</body>
</html>
"""

                def fulfill_mail(route, *_args):
                    if route.request.resource_type == "document":
                        route.fulfill(
                            status=200,
                            content_type="text/html; charset=utf-8",
                            body=mail_html,
                        )
                    else:
                        route.fulfill(status=204, body="")

                context.route("https://mail.google.com/**", fulfill_mail)
                mail_page = context.new_page()
                mail_page.goto(
                    "https://mail.google.com/mail/u/0/#inbox/fake-message",
                    wait_until="domcontentloaded",
                )
                mail_page.wait_for_selector(".lct-mail-banner-host", state="attached", timeout=15000)
                cdp_m = context.new_cdp_session(mail_page)
                cdp_m.send("DOM.enable")
                mail_banner_text = wait_shadow_by_class(
                    cdp_m,
                    mail_page,
                    "lct-mail-banner-host",
                    lambda nodes: (
                        "".join(_node_text(n) for n in nodes)
                        if shadow_find_button(nodes, {"翻訳", "Translate"})
                        else None
                    ),
                    timeout_ms=15000,
                )
                check(
                    "Gmail mail banner detects the English message and offers Translate",
                    mail_banner_text is not None
                    and ("英語" in mail_banner_text or "English" in mail_banner_text),
                    mail_banner_text[:400] if mail_banner_text else None,
                )
                translate_btn = shadow_find_button(
                    shadow_nodes_by_class(cdp_m, "lct-mail-banner-host"),
                    {"翻訳", "Translate"},
                )
                cdp_click_node(mail_page, cdp_m, translate_btn)
                mail_body_sel = 'div.a3s[data-message-id="msg-1"]'
                mail_page.wait_for_function(
                    """() => (document.querySelector('div.a3s[data-message-id="msg-1"]')?.textContent || '').includes('【訳')""",
                    timeout=15000,
                )
                mail_translated_body = mail_page.locator(mail_body_sel).inner_text()
                mail_done_nodes = shadow_nodes_by_class(cdp_m, "lct-mail-banner-host")
                mail_done_text = "".join(_node_text(n) for n in mail_done_nodes)
                show_original_btn = shadow_find_button(
                    mail_done_nodes, {"原文を表示", "Show original"}
                )
                check(
                    "Mail banner translates the message body in place and offers Show original",
                    "【訳" in mail_translated_body
                    and show_original_btn is not None
                    and ("翻訳済み" in mail_done_text or "Translated" in mail_done_text),
                    {"body": mail_translated_body, "banner": mail_done_text[:300]},
                )
                cdp_click_node(mail_page, cdp_m, show_original_btn)
                mail_page.wait_for_function(
                    """() => {
                        const body = document.querySelector('div.a3s[data-message-id="msg-1"]');
                        const text = body?.textContent || '';
                        return text.includes('Hello, this is the email body') && !text.includes('【訳');
                    }""",
                    timeout=10000,
                )
                check(
                    "Mail banner Show original restores the message text",
                    "Hello, this is the email body" in mail_page.locator(mail_body_sel).inner_text(),
                )
                mail_requests_before_toggle = mock_state.translate_requests
                show_translation_btn = shadow_find_button(
                    shadow_nodes_by_class(cdp_m, "lct-mail-banner-host"),
                    {"訳を表示", "Show translation"},
                )
                cdp_click_node(mail_page, cdp_m, show_translation_btn)
                mail_page.wait_for_function(
                    """() => (document.querySelector('div.a3s[data-message-id="msg-1"]')?.textContent || '').includes('【訳')""",
                    timeout=10000,
                )
                check(
                    "Mail banner toggles back to the translation without a new model request",
                    mock_state.translate_requests == mail_requests_before_toggle,
                    mock_state.translate_requests - mail_requests_before_toggle,
                )
                close_btn = shadow_find_button(
                    shadow_nodes_by_class(cdp_m, "lct-mail-banner-host"),
                    {"×"},
                )
                cdp_click_node(mail_page, cdp_m, close_btn)
                mail_page.wait_for_function(
                    "() => document.querySelectorAll('.lct-mail-banner-host').length === 0",
                    timeout=5000,
                )
                mail_after_dismiss = mail_page.locator(mail_body_sel).inner_text()
                check(
                    "Closing the mail banner removes it and restores the original text",
                    "Hello, this is the email body" in mail_after_dismiss
                    and "【訳" not in mail_after_dismiss,
                    mail_after_dismiss,
                )
                cdp_m.detach()
                mail_page.close()
                sw.evaluate(
                    "() => self.LctBgSettings.saveSettings({ mailBannerEnabled: false })"
                )

                # E2E-14b: Outlook reading-pane banner (mocked Outlook origin)
                sw.evaluate(
                    "() => self.LctBgSettings.saveSettings({ mailBannerEnabled: true })"
                )
                outlook_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Fake Outlook</title></head>
<body>
  <div role="document">
    <div data-testid="message-body" dir="auto">Hello, this is the Outlook message body and it is meant for our translation test with your local model. Please let us know when you have all the details.</div>
  </div>
</body>
</html>
"""

                def fulfill_outlook(route, *_args):
                    if route.request.resource_type == "document":
                        route.fulfill(
                            status=200,
                            content_type="text/html; charset=utf-8",
                            body=outlook_html,
                        )
                    else:
                        route.fulfill(status=204, body="")

                context.route("https://outlook.live.com/**", fulfill_outlook)
                outlook_page = context.new_page()
                outlook_page.goto(
                    "https://outlook.live.com/mail/0/inbox/id/fake-message",
                    wait_until="domcontentloaded",
                )
                outlook_page.wait_for_selector(".lct-mail-banner-host", state="attached", timeout=15000)
                cdp_o = context.new_cdp_session(outlook_page)
                cdp_o.send("DOM.enable")
                outlook_banner_text = wait_shadow_by_class(
                    cdp_o,
                    outlook_page,
                    "lct-mail-banner-host",
                    lambda nodes: (
                        "".join(_node_text(n) for n in nodes)
                        if shadow_find_button(nodes, {"翻訳", "Translate"})
                        else None
                    ),
                    timeout_ms=15000,
                )
                check(
                    "Outlook reading-pane banner detects the English message and offers Translate",
                    outlook_banner_text is not None
                    and ("英語" in outlook_banner_text or "English" in outlook_banner_text),
                    outlook_banner_text[:400] if outlook_banner_text else None,
                )
                outlook_translate_btn = shadow_find_button(
                    shadow_nodes_by_class(cdp_o, "lct-mail-banner-host"),
                    {"翻訳", "Translate"},
                )
                cdp_click_node(outlook_page, cdp_o, outlook_translate_btn)
                outlook_page.wait_for_function(
                    """() => (document.querySelector('[data-testid="message-body"]')?.textContent || '').includes('【訳')""",
                    timeout=15000,
                )
                outlook_body_text = outlook_page.locator('[data-testid="message-body"]').inner_text()
                check(
                    "Outlook reading-pane body translates in place",
                    "【訳" in outlook_body_text,
                    outlook_body_text,
                )
                cdp_o.detach()
                outlook_page.close()
                sw.evaluate(
                    "() => self.LctBgSettings.saveSettings({ mailBannerEnabled: false })"
                )
            finally:
                context.close()

            # -------------------------------------------------------------
            # E2E-15: YouTube caption translation (temp extension copy with
            # https://www.youtube.com/* host permission, emulating the
            # activeTab grant a real action-popup click carries)
            # -------------------------------------------------------------
            print("15. YouTube caption translation (mocked watch page):")
            ext_copy = Path(tempfile.mkdtemp(prefix="locallate-ext-copy-", dir=tmp_dir)) / "ext"
            shutil.copytree(
                REPO_ROOT,
                ext_copy,
                ignore=shutil.ignore_patterns(
                    ".git", "tests", "docs", "assets", ".commandcode",
                    "vendor", "*.md", "__pycache__", "*.pyc"
                ),
            )
            copy_manifest_path = ext_copy / "manifest.json"
            copy_manifest = json.loads(copy_manifest_path.read_text(encoding="utf-8"))
            copy_hosts = copy_manifest.setdefault("host_permissions", [])
            for origin in (
                "https://www.youtube.com/*",
                "https://m.youtube.com/*",
                "https://youtube.com/*",
            ):
                if origin not in copy_hosts:
                    copy_hosts.append(origin)
            copy_manifest_path.write_text(
                json.dumps(copy_manifest, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

            yt_args = [
                "--no-sandbox",
                "--disable-gpu",
                f"--disable-extensions-except={ext_copy}",
                f"--load-extension={ext_copy}",
            ]
            if not headed:
                yt_args.insert(0, "--headless=new")
            yt_launch_kwargs = {
                "user_data_dir": str(tmp_dir / "yt-profile"),
                "headless": False,
                "ignore_default_args": [
                    "--disable-extensions",
                    "--disable-component-extensions-with-background-pages",
                ],
                "args": yt_args,
            }
            if exe:
                yt_launch_kwargs["executable_path"] = exe
            yt_context = p.chromium.launch_persistent_context(**yt_launch_kwargs)
            try:
                yt_sw = (
                    yt_context.service_workers[0]
                    if yt_context.service_workers
                    else yt_context.wait_for_event("serviceworker", timeout=15000)
                )
                yt_ext_id = yt_sw.url.split("/")[2]
                yt_sw.evaluate(
                    """async (llmUrl) => {
                        await self.LctBgSettings.getSettings();
                        await new Promise(r => setTimeout(r, 300));
                        return await self.LctBgSettings.saveSettings({
                            provider: 'lmstudio',
                            lmstudioUrl: llmUrl,
                            selectedModel: 'mock-translate-model',
                            requestFormat: 'default',
                            sourceLanguage: 'en',
                            targetLanguage: 'ja',
                            cacheMode: 'off',
                            useGlossary: false,
                            youtubeCaptionMode: 'replace',
                            youtubeCaptionAutoEnable: false,
                            pageTranslationMode: 'replace'
                        });
                    }""",
                    llm_url,
                )

                yt_timedtext = json.dumps(
                    {
                        "events": [
                            {
                                "tStartMs": 0,
                                "dDurationMs": 3000,
                                "segs": [{"utf8": "Hello from the caption track."}],
                            },
                            {
                                "tStartMs": 3000,
                                "dDurationMs": 3000,
                                "segs": [{"utf8": "Second caption line here."}],
                            },
                        ]
                    }
                )
                yt_html = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Fake YouTube</title></head>
<body style="margin:0">
  <div id="movie_player" style="position:relative;width:640px;height:360px;background:#000">
    <video width="640" height="360"></video>
  </div>
  <script>
    window.ytInitialPlayerResponse = {
      videoDetails: { videoId: 'test123', defaultAudioLanguage: 'en' },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{
            baseUrl: 'https://www.youtube.com/api/timedtext?v=test123&lang=en&kind=asr',
            languageCode: 'en',
            kind: 'asr',
            vssId: 'a.en'
          }]
        }
      }
    };
  </script>
</body>
</html>
"""

                def fulfill_yt(route, *_args):
                    url = route.request.url
                    if "/api/timedtext" in url:
                        route.fulfill(
                            status=200,
                            content_type="application/json; charset=utf-8",
                            body=yt_timedtext,
                        )
                    elif route.request.resource_type == "document" and "/watch" in url:
                        route.fulfill(
                            status=200,
                            content_type="text/html; charset=utf-8",
                            body=yt_html,
                        )
                    else:
                        route.fulfill(status=204, body="")

                yt_context.route("https://www.youtube.com/**", fulfill_yt)
                yt_page = yt_context.new_page()
                yt_url = "https://www.youtube.com/watch?v=test123"
                yt_page.goto(yt_url, wait_until="domcontentloaded")

                yt_popup = yt_context.new_page()
                yt_popup.goto(
                    f"chrome-extension://{yt_ext_id}/popup/popup.html",
                    wait_until="domcontentloaded",
                )
                yt_popup_tab = yt_popup.evaluate(
                    "async () => { const t = await chrome.tabs.getCurrent(); return t ? { id: t.id } : null; }"
                )
                yt_tab_info = yt_sw.evaluate(
                    """async ({ targetUrl, popupTabId }) => {
                        const tabs = await chrome.tabs.query({});
                        const target = tabs.find(t => t.url === targetUrl);
                        const popup = tabs.find(t => t.id === popupTabId);
                        if (!target || !popup) return null;
                        if (popup.windowId !== target.windowId) {
                            await chrome.tabs.move(popup.id, { windowId: target.windowId, index: -1 });
                        }
                        await chrome.tabs.update(target.id, { active: true });
                        return { targetId: target.id };
                    }""",
                    {
                        "targetUrl": yt_url,
                        "popupTabId": yt_popup_tab["id"] if yt_popup_tab else None,
                    },
                )
                yt_popup.reload(wait_until="domcontentloaded")
                yt_popup.wait_for_function(
                    "() => (document.getElementById('modelTriggerLabel')?.textContent || '').includes('mock-translate-model')",
                    timeout=15000,
                )
                yt_popup.wait_for_function(
                    "() => !!document.querySelector('#providerStatus .status-dot.connected')",
                    timeout=15000,
                )
                yt_popup.wait_for_function(
                    "() => document.getElementById('translateBtn')?.disabled === false",
                    timeout=15000,
                )
                yt_popup.wait_for_function(
                    "() => document.getElementById('youtubeCaptionBtn')?.hidden === false",
                    timeout=15000,
                )
                yt_popup_state = yt_popup.evaluate(
                    """() => ({
                        pressed: document.getElementById('youtubeCaptionBtn')?.getAttribute('aria-pressed'),
                        modeHidden: document.getElementById('youtubeCaptionModeRow')?.hidden,
                        styleHidden: document.getElementById('youtubeCaptionStyleControls')?.hidden
                    })"""
                )
                check(
                    "Popup shows the YouTube caption toggle on a watch page in the off state",
                    bool(yt_tab_info)
                    and yt_popup_state["pressed"] == "false"
                    and yt_popup_state["modeHidden"] is True
                    and yt_popup_state["styleHidden"] is True,
                    {"tabs": yt_tab_info, "popup": yt_popup_state},
                )

                yt_popup.locator("#youtubeCaptionBtn").evaluate("el => el.click()")
                yt_popup.wait_for_function(
                    """() => {
                        const b = document.getElementById('youtubeCaptionBtn');
                        return !!b && b.getAttribute('aria-pressed') === 'true'
                            && b.getAttribute('aria-busy') !== 'true';
                    }""",
                    timeout=25000,
                )
                cdp_yt = yt_context.new_cdp_session(yt_page)
                cdp_yt.send("DOM.enable")

                def yt_overlay_predicate(nodes):
                    text = "".join(_node_text(n) for n in nodes)
                    return text if "【訳" in text else None

                yt_overlay = wait_shadow(
                    cdp_yt, yt_page, "lct-caption-overlay", yt_overlay_predicate, timeout_ms=15000
                )
                yt_controls = yt_popup.evaluate(
                    """() => ({
                        pressed: document.getElementById('youtubeCaptionBtn')?.getAttribute('aria-pressed'),
                        modeHidden: document.getElementById('youtubeCaptionModeRow')?.hidden,
                        styleHidden: document.getElementById('youtubeCaptionStyleControls')?.hidden
                    })"""
                )
                check(
                    "Enabling YouTube captions injects the overlay and translates cue text",
                    yt_overlay is not None
                    and "【訳" in yt_overlay
                    and yt_controls["modeHidden"] is False
                    and yt_controls["styleHidden"] is False,
                    {"overlay": yt_overlay[:400] if yt_overlay else None, "popup": yt_controls},
                )

                yt_popup.evaluate(
                    """() => {
                        const cb = document.getElementById('youtubeCaptionBilingual');
                        cb.checked = true;
                        cb.dispatchEvent(new Event('change', { bubbles: true }));
                    }"""
                )
                deadline = time.time() + 5
                yt_mode = None
                while time.time() < deadline:
                    yt_mode = yt_sw.evaluate(
                        "async () => (await self.LctBgSettings.getSettings()).youtubeCaptionMode"
                    )
                    if yt_mode == "bilingual":
                        break
                    yt_popup.wait_for_timeout(100)

                def yt_bilingual_predicate(nodes):
                    text = "".join(_node_text(n) for n in nodes)
                    if "Hello from the caption track." in text and "【訳" in text:
                        return text
                    return None

                yt_bilingual_overlay = wait_shadow(
                    cdp_yt, yt_page, "lct-caption-overlay", yt_bilingual_predicate, timeout_ms=10000
                )
                check(
                    "Popup bilingual switch shows the original and translated caption together",
                    yt_mode == "bilingual"
                    and yt_bilingual_overlay is not None
                    and "Hello from the caption track." in yt_bilingual_overlay
                    and "【訳" in yt_bilingual_overlay,
                    {
                        "mode": yt_mode,
                        "overlay": yt_bilingual_overlay[:400] if yt_bilingual_overlay else None,
                    },
                )

                yt_popup.locator("#youtubeCaptionBtn").evaluate("el => el.click()")
                yt_popup.wait_for_function(
                    """() => document.getElementById('youtubeCaptionBtn')?.getAttribute('aria-pressed') === 'false'""",
                    timeout=15000,
                )
                yt_page.wait_for_function(
                    "() => !document.getElementById('lct-caption-overlay')",
                    timeout=10000,
                )
                yt_native_hide = yt_page.evaluate(
                    "() => document.querySelectorAll('#lct-caption-native-hide').length"
                )
                check(
                    "Toggling YouTube captions off removes the overlay and restores native captions",
                    yt_native_hide == 0,
                    yt_native_hide,
                )
                cdp_yt.detach()
                yt_popup.close()
                yt_page.close()
            finally:
                yt_context.close()

            # -------------------------------------------------------------
            # E2E-16: PDF auto-redirect (FR-13) via declarativeNetRequest
            # -------------------------------------------------------------
            print("16. PDF auto-redirect (declarativeNetRequest):")
            redirect_ext = Path(tempfile.mkdtemp(prefix="locallate-ext-redirect-", dir=tmp_dir)) / "ext"
            shutil.copytree(
                REPO_ROOT,
                redirect_ext,
                ignore=shutil.ignore_patterns(
                    ".git", "tests", "docs", "assets", ".commandcode",
                    "*.md", "__pycache__", "*.pyc"
                ),
            )
            redirect_manifest_path = redirect_ext / "manifest.json"
            redirect_manifest = json.loads(redirect_manifest_path.read_text(encoding="utf-8"))
            redirect_hosts = redirect_manifest.setdefault("host_permissions", [])
            if "<all_urls>" not in redirect_hosts:
                redirect_hosts.append("<all_urls>")
            redirect_manifest.pop("optional_host_permissions", None)
            redirect_manifest_path.write_text(
                json.dumps(redirect_manifest, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

            redirect_args = [
                "--no-sandbox",
                "--disable-gpu",
                f"--disable-extensions-except={redirect_ext}",
                f"--load-extension={redirect_ext}",
            ]
            if not headed:
                redirect_args.insert(0, "--headless=new")
            redirect_launch_kwargs = {
                "user_data_dir": str(tmp_dir / "redirect-profile"),
                "headless": False,
                "ignore_default_args": [
                    "--disable-extensions",
                    "--disable-component-extensions-with-background-pages",
                ],
                "args": redirect_args,
            }
            if exe:
                redirect_launch_kwargs["executable_path"] = exe
            redirect_context = p.chromium.launch_persistent_context(**redirect_launch_kwargs)
            try:
                redir_sw = (
                    redirect_context.service_workers[0]
                    if redirect_context.service_workers
                    else redirect_context.wait_for_event("serviceworker", timeout=15000)
                )
                redir_ext_id = redir_sw.url.split("/")[2]
                sync_result = redir_sw.evaluate(
                    """async (llmUrl) => {
                        await self.LctBgSettings.getSettings();
                        await new Promise(r => setTimeout(r, 300));
                        await self.LctBgSettings.saveSettings({
                            provider: 'lmstudio',
                            lmstudioUrl: llmUrl,
                            selectedModel: 'mock-translate-model',
                            requestFormat: 'default',
                            sourceLanguage: 'en',
                            targetLanguage: 'ja',
                            cacheMode: 'off',
                            useGlossary: false,
                            pdfOcrEnabled: false,
                            pdfAutoRedirect: true
                        });
                        const res = await self.LctBgPdfRedirect.syncPdfRedirectRules();
                        const rules = await chrome.declarativeNetRequest.getDynamicRules();
                        return { res, ruleIds: rules.map(r => r.id) };
                    }""",
                    llm_url,
                )
                check(
                    "Enabling PDF auto-redirect installs a DNR redirect rule",
                    sync_result["res"].get("ok") is True
                    and sync_result["res"].get("enabled") is True
                    and sync_result["res"].get("mode") in ("response-headers", "url-pattern")
                    and 9001 in sync_result["ruleIds"],
                    sync_result,
                )

                redirect_path = (
                    "/online-doc"
                    if sync_result["res"].get("mode") == "response-headers"
                    else "/online-doc.pdf"
                )
                redir_page = redirect_context.new_page()
                redir_errors = []
                redir_page.on("pageerror", lambda err: redir_errors.append(str(err)))
                try:
                    redir_page.goto(f"{fixture_url}{redirect_path}", wait_until="domcontentloaded")
                except Exception:
                    pass
                deadline = time.time() + 20
                while time.time() < deadline:
                    if (
                        f"chrome-extension://{redir_ext_id}/pdf/viewer.html" in redir_page.url
                        and "redirected=1" in redir_page.url
                    ):
                        break
                    redir_page.wait_for_timeout(100)
                redirected_url = redir_page.url
                check(
                    "Online PDF redirects to the extension viewer",
                    f"chrome-extension://{redir_ext_id}/pdf/viewer.html" in redirected_url
                    and "redirected=1" in redirected_url,
                    {"url": redirected_url, "mode": sync_result["res"].get("mode")},
                )
                redir_page.wait_for_function(
                    """() => Array.from(document.querySelectorAll('.pdf-overlay-box'))
                        .some(b => (b.textContent || '').includes('【訳'))""",
                    timeout=20000,
                )
                redir_boxes = redir_page.evaluate(
                    "() => Array.from(document.querySelectorAll('.pdf-overlay-box')).map(b => b.textContent.trim()).filter(Boolean)"
                )
                redir_link_text = redir_page.locator("#pdfOriginalLink").inner_text().strip()
                check(
                    "Redirected viewer renders the translated PDF and shows the built-in-viewer link",
                    len(redir_boxes) >= 2
                    and all("【訳" in t for t in redir_boxes)
                    and "元の組み込みビューアで開く" in redir_link_text
                    and len(redir_errors) == 0,
                    {"boxes": redir_boxes, "link": redir_link_text, "errors": redir_errors},
                )

                clear_result = redir_sw.evaluate(
                    """async () => {
                        await self.LctBgSettings.saveSettings({ pdfAutoRedirect: false });
                        const res = await self.LctBgPdfRedirect.syncPdfRedirectRules();
                        const rules = await chrome.declarativeNetRequest.getDynamicRules();
                        return { res, ruleIds: rules.map(r => r.id) };
                    }"""
                )
                check(
                    "Disabling PDF auto-redirect clears the dynamic rules",
                    clear_result["res"].get("ok") is True
                    and clear_result["res"].get("enabled") is False
                    and 9001 not in clear_result["ruleIds"]
                    and 9002 not in clear_result["ruleIds"],
                    clear_result,
                )
                redir_page.close()
            finally:
                redirect_context.close()
    finally:
        llm_server.shutdown()
        fixture_server.shutdown()
        shutil.rmtree(tmp_dir, ignore_errors=True)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
