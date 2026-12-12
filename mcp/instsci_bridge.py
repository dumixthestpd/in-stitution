"""Thin, pinned InstSci adapter. JSON on stdin/stdout; no credential import.

Uses Rimagination/instsci (MIT), revision recorded in docs/research-coordinator.md.
Institutional capture attaches to an existing page; it never launches a second
browser, exports cookies, drives login or closes the user's browser.
"""
import contextlib
import base64
import hashlib
import importlib.metadata
import io
import inspect
import json
import logging
from pathlib import Path
import re
import sys
from urllib.parse import urlparse, unquote

REVISION = "7a233a4df767c7fe64f03491ef1b6abe84d08c34"


def check_revision():
    distribution = importlib.metadata.distribution("instsci")
    direct = json.loads(distribution.read_text("direct_url.json") or "{}")
    if direct.get("vcs_info", {}).get("commit_id") != REVISION:
        raise RuntimeError("Unsupported InstSci revision")


def configuration(directory):
    from instsci.config import Config
    root = Path(directory).resolve()
    return Config(output_dir=str(root / "papers"), cache_dir=str(root / "cache"),
                  cookie_path=str(root / "unused-cookies.json"),
                  chrome_profile_dir=str(root / "unused-profile"),
                  carsi_cookie_dir=str(root / "unused-carsi"))


def save_paper(directory, doi, title, authors, text, pdf_path=""):
    root = Path(directory).resolve() / "articles" / hashlib.sha256(doi.lower().encode()).hexdigest()
    root.mkdir(parents=True, exist_ok=True)
    payload = {"doi": doi, "title": title, "authors": authors,
               "full_text": text, "pdf_path": pdf_path, "source": "InstSci"}
    (root / "paper.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return {"status": "retrieved", "doi": doi, "title": title, "authors": authors,
            "textLength": len(text), "excerpt": text[:12000],
            "pdfPath": pdf_path or None, "source": "InstSci"}


def capture(request):
    from playwright.sync_api import sync_playwright
    from instsci.publisher_batch import PublisherBatchDownloader, DownloadResult, PaperRecord
    from instsci.publisher_profiles import infer_publisher_profile_from_url
    from instsci.extractors.pdf_extractor import extract_from_bytes

    class CaptureOnly(PublisherBatchDownloader):
        # Replace InstSci's HTTP cookie-copy transport with a same-origin
        # browser fetch. Cookies never leave Chrome. Keep native capture as
        # fallback, but leave SSO and human verification to the extension.
        def _fetch_pdf_url(self, url, *, page=None):
            if page is None:
                return None, url
            try:
                data = page.evaluate("""async target => {
                  const url = new URL(target);
                  if (url.protocol !== 'https:' || url.origin !== location.origin || url.username || url.password) return null;
                  const response = await fetch(url.href, {credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(15000)});
                  if (!response.ok || !response.body) return null;
                  const reader = response.body.getReader(); const chunks = []; let size = 0;
                  while (true) {
                    const {done,value} = await reader.read(); if (done) break;
                    size += value.length;
                    if (size > 32 * 1024 * 1024) { await reader.cancel(); return null; }
                    chunks.push(value);
                  }
                  let binary = '';
                  for (const bytes of chunks) for (let i=0;i<bytes.length;i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384));
                  return btoa(binary);
                }""", url)
                return (base64.b64decode(data), url) if data else (None, url)
            except Exception:
                return None, url

        def _complete_login_from_current_page(self, page, result):
            return False

        def _wait_for_challenge(self, page, result, **kwargs):
            return False

        def _event(self, *args, **kwargs):
            name = str(args[1]) if len(args) > 1 else ""
            if re.fullmatch(r"[a-z_]{1,80}", name):
                self.capture_events = (getattr(self, "capture_events", []) + [name])[-25:]
            return None

        def _write_diagnostic(self, *args, **kwargs):
            return None

    endpoint = urlparse(request["endpoint"])
    if endpoint.scheme != "ws" or endpoint.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Loopback browser required")
    with sync_playwright() as playwright:
        if "no_defaults" not in inspect.signature(playwright.chromium.connect_over_cdp).parameters:
            return {"status": "capture_unavailable", "reason": "safe_cdp_attach_unavailable"}
        browser = playwright.chromium.connect_over_cdp(request["endpoint"], no_defaults=True, timeout=10000)
        page = None
        # Target IDs bind the operation to the coordinator-created tab.
        for candidate_context in browser.contexts:
            for candidate in candidate_context.pages:
                session = candidate_context.new_cdp_session(candidate)
                try:
                    target = session.send("Target.getTargetInfo")["targetInfo"]["targetId"]
                    if target == request["targetId"]:
                        page = candidate
                        break
                finally:
                    session.detach()
            if page:
                break
        if page is None:
            return {"status": "needs_user", "reason": "article_tab_closed"}
        profile = infer_publisher_profile_from_url(page.url)
        if not profile:
            return {"status": "capture_unavailable", "reason": "publisher_not_supported_by_instsci"}
        doi = request["doi"]
        identity = page.evaluate("""() => ({doi:document.querySelector('meta[name="citation_doi"],meta[name="dc.identifier" i]')?.content || '',challenge:/just a moment|checking your browser|security verification/i.test(document.title) || !!document.querySelector('#challenge-stage,#challenge-running,#challenge-form')})""")
        metadata_doi = identity["doi"].strip().lower().removeprefix("https://doi.org/").removeprefix("doi:").strip()
        matches = metadata_doi == doi.lower() if metadata_doi else unquote(urlparse(page.url).path).lower().endswith("/" + doi.lower())
        if identity["challenge"] or not matches:
            return {"status": "needs_user", "reason": "article_identity_or_verification_changed"}
        title = page.title()
        downloader = CaptureOnly(configuration(request["directory"]), profile=profile,
                                 pdf_timeout_sec=15, login_timeout_sec=1)
        result = DownloadResult(doi=doi, status="pending", article_url=page.url)
        body, _ = downloader._capture_pdf(page, doi, result)
        if not body:
            return {"status": "needs_user", "reason": "native_capture_not_completed", "automaticRetry": False,
                    "stages": getattr(downloader, "capture_events", [])}
        if len(body) > 32 * 1024 * 1024:
            return {"status": "needs_user", "reason": "article_size_limit"}
        text = extract_from_bytes(body)
        record = PaperRecord(doi=doi, title=title)
        if not downloader._text_matches_record(text, record, fallback_title=""):
            return {"status": "needs_user", "reason": "pdf_identity_not_verified"}
        if len(text or "") < 1000:
            return {"status": "needs_user", "reason": "full_text_not_extracted"}
        root = Path(request["directory"]).resolve() / "articles" / hashlib.sha256(doi.lower().encode()).hexdigest()
        root.mkdir(parents=True, exist_ok=True)
        pdf_path = root / "article.pdf"
        pdf_path.write_bytes(body)
        return save_paper(request["directory"], doi, title, [], text, str(pdf_path))


def run(request):
    check_revision()
    operation = request["operation"]
    if operation == "probe":
        return {"status": "available", "revision": REVISION}
    if operation == "search":
        from instsci.sources.semantic_scholar import search
        results = search(request["query"], limit=request.get("limit", 5))
        return {"source": "InstSci / Semantic Scholar", "articles": [
            {"doi": paper.doi, "title": paper.title, "authors": paper.authors,
             "year": paper.year, "abstract": paper.abstract, "url": paper.url}
            for paper in results]}
    if operation == "open_access":
        from instsci.fetcher import PaperFetcher
        doi = request["doi"]
        # Deliberately use only OA discovery: the full fetcher can start its own
        # browser, use an unrelated campus gateway or run additional retries.
        paper = PaperFetcher(configuration(request["directory"]))._try_open_access(doi)
        if paper and len(paper.full_text or "") >= 1000 and paper.doi.lower() == doi.lower():
            return save_paper(request["directory"], doi, paper.title, paper.authors,
                              paper.full_text, paper.pdf_path or "")
        return {"status": "institution_required", "doi": doi}
    if operation == "browser_capture":
        return capture(request)
    raise ValueError("Unsupported operation")


def main():
    logging.disable(logging.CRITICAL)
    try:
        request = json.loads(sys.stdin.read(65536))
        if "doi" in request and not re.fullmatch(r"10\.\d{4,9}/[^\s]+", request["doi"]):
            raise ValueError("Invalid DOI")
        # Third-party progress output must not enter the JSON protocol.
        with contextlib.redirect_stdout(io.StringIO()):
            result = run(request)
        print(json.dumps(result, ensure_ascii=False))
    except Exception:
        print(json.dumps({"error": "InstSci operation failed"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
