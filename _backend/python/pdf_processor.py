#!/usr/bin/env python3
"""
Flourish Document Management — Local PDF Text Extraction & Conditional RapidOCR Pipeline.

- Uses PyMuPDF (fitz) to read PDF metadata, page count, and digital text per page.
- Never modifies the original PDF file (read-only access).
- Runs RapidOCR (ONNX Runtime, CPU) ONLY on pages that lack adequate digital text.
- Outputs structured JSON to stdout.
"""

import argparse
import json
import os
import re
import sys
import time
from typing import Any, Dict, List, Optional

import pymupdf as fitz  # PyMuPDF


def count_meaningful_chars(text: str) -> int:
    """Count meaningful alphanumeric characters (Latin + digits) to detect scanned/empty pages."""
    if not text:
        return 0
    # Exclude replacement chars / private-use / pure whitespace
    cleaned = re.sub(r"[^A-Za-z0-9À-ÿ]", "", text)
    return len(cleaned)


def normalize_extracted_text(text: str) -> str:
    """Normalize extracted text while preserving paragraph boundaries and readability."""
    if not text:
        return ""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # Remove null bytes and non-printable control characters except newline/tab
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    # Fix soft hyphenation at line breaks (e.g. "pelak-\nsanaan" -> "pelaksanaan")
    text = re.sub(r"([A-Za-zÀ-ÿ])-\n([A-Za-zÀ-ÿ])", r"\1\2", text)
    # Collapse excessive spaces on each line
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    # Preserve blank lines as paragraph breaks, collapse >2 consecutive newlines
    joined = "\n".join(lines)
    joined = re.sub(r"\n{3,}", "\n\n", joined)
    return joined.strip()


class OcrEngineHolder:
    """Lazy-initialized RapidOCR ONNX Runtime engine so digital-only PDFs pay zero OCR startup cost."""

    def __init__(self, model_dir: Optional[str] = None) -> None:
        self._engine = None
        self._model_dir = model_dir

    def get_engine(self):
        if self._engine is None:
            from rapidocr_onnxruntime import RapidOCR

            kwargs: Dict[str, Any] = {}
            if self._model_dir and os.path.isdir(self._model_dir):
                det_path = os.path.join(self._model_dir, "det.onnx")
                rec_path = os.path.join(self._model_dir, "rec.onnx")
                cls_path = os.path.join(self._model_dir, "cls.onnx")
                if os.path.isfile(det_path):
                    kwargs["det_model_path"] = det_path
                if os.path.isfile(rec_path):
                    kwargs["rec_model_path"] = rec_path
                if os.path.isfile(cls_path):
                    kwargs["cls_model_path"] = cls_path
            self._engine = RapidOCR(**kwargs)
        return self._engine

    def ocr_image_bytes(self, image_bytes: bytes) -> Dict[str, Any]:
        engine = self.get_engine()
        result, elapse = engine(image_bytes)
        if not result:
            return {"text": "", "line_count": 0, "avg_confidence": 0.0, "elapse": elapse}

        # Sort boxes top-to-bottom, then left-to-right for natural reading order
        def sort_key(item):
            box = item[0]
            y_top = min(pt[1] for pt in box)
            x_left = min(pt[0] for pt in box)
            # Group lines within ~12px vertical tolerance
            return (round(y_top / 12.0), x_left)

        sorted_items = sorted(result, key=sort_key)
        lines: List[str] = []
        confidences: List[float] = []
        for item in sorted_items:
            text_val = str(item[1]).strip()
            if text_val:
                lines.append(text_val)
                try:
                    confidences.append(float(item[2]))
                except (ValueError, TypeError):
                    pass

        avg_conf = sum(confidences) / len(confidences) if confidences else 0.0
        return {
            "text": "\n".join(lines),
            "line_count": len(lines),
            "avg_confidence": round(avg_conf, 4),
            "elapse": elapse,
        }


def process_pdf(
    pdf_path: str,
    min_chars: int = 40,
    dpi: int = 200,
    model_dir: Optional[str] = None,
) -> Dict[str, Any]:
    start_ts = time.perf_counter()
    if not os.path.isfile(pdf_path):
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")

    ocr_holder = OcrEngineHolder(model_dir=model_dir)
    pages_output: List[Dict[str, Any]] = []
    digital_pages = 0
    ocr_pages = 0
    empty_pages = 0

    with fitz.open(pdf_path) as doc:
        raw_meta = doc.metadata or {}
        metadata = {
            "title": (raw_meta.get("title") or "").strip() or None,
            "author": (raw_meta.get("author") or "").strip() or None,
            "subject": (raw_meta.get("subject") or "").strip() or None,
            "keywords": (raw_meta.get("keywords") or "").strip() or None,
            "creator": (raw_meta.get("creator") or "").strip() or None,
            "producer": (raw_meta.get("producer") or "").strip() or None,
            "creation_date": (raw_meta.get("creationDate") or "").strip() or None,
        }
        page_count = doc.page_count

        for idx in range(page_count):
            page_num = idx + 1
            page = doc.load_page(idx)

            # 1. Extract digital text with PyMuPDF
            digital_raw = page.get_text("text") or ""
            digital_text = normalize_extracted_text(digital_raw)
            digital_chars = count_meaningful_chars(digital_text)

            if digital_chars >= min_chars:
                digital_pages += 1
                pages_output.append(
                    {
                        "page_number": page_num,
                        "extraction_method": "pymupdf",
                        "text": digital_text,
                        "char_count": len(digital_text),
                        "meaningful_chars": digital_chars,
                        "ocr_confidence": None,
                    }
                )
                continue

            # 2. Fallback to RapidOCR (render page in memory without modifying original PDF)
            pix = page.get_pixmap(dpi=dpi, alpha=False)
            png_bytes = pix.tobytes("png")
            ocr_res = ocr_holder.ocr_image_bytes(png_bytes)
            ocr_text = normalize_extracted_text(ocr_res["text"])
            ocr_chars = count_meaningful_chars(ocr_text)

            # Combine with any small digital text if OCR returned less than digital
            if ocr_chars >= digital_chars and ocr_chars > 0:
                ocr_pages += 1
                pages_output.append(
                    {
                        "page_number": page_num,
                        "extraction_method": "rapidocr",
                        "text": ocr_text,
                        "char_count": len(ocr_text),
                        "meaningful_chars": ocr_chars,
                        "ocr_confidence": ocr_res["avg_confidence"],
                    }
                )
            elif digital_chars > 0:
                digital_pages += 1
                pages_output.append(
                    {
                        "page_number": page_num,
                        "extraction_method": "pymupdf",
                        "text": digital_text,
                        "char_count": len(digital_text),
                        "meaningful_chars": digital_chars,
                        "ocr_confidence": None,
                    }
                )
            else:
                empty_pages += 1
                pages_output.append(
                    {
                        "page_number": page_num,
                        "extraction_method": "rapidocr",
                        "text": "",
                        "char_count": 0,
                        "meaningful_chars": 0,
                        "ocr_confidence": 0.0,
                    }
                )

    elapsed_ms = round((time.perf_counter() - start_ts) * 1000)
    return {
        "ok": True,
        "page_count": page_count,
        "metadata": metadata,
        "stats": {
            "digital_pages": digital_pages,
            "ocr_pages": ocr_pages,
            "empty_pages": empty_pages,
            "elapsed_ms": elapsed_ms,
        },
        "pages": pages_output,
    }


def health_check() -> Dict[str, Any]:
    info: Dict[str, Any] = {"ok": True, "pymupdf_version": fitz.__doc__ or "installed"}
    try:
        from rapidocr_onnxruntime import RapidOCR

        _ = RapidOCR()
        info["rapidocr"] = "ready"
    except Exception as exc:
        info["ok"] = False
        info["rapidocr"] = f"error: {exc}"
    return info


def main() -> None:
    parser = argparse.ArgumentParser(description="Flourish Local PDF + RapidOCR Processor")
    parser.add_argument("--health", action="store_true", help="Run health check")
    parser.add_argument("--pdf", type=str, help="Path to PDF file")
    parser.add_argument("--min-chars", type=int, default=40, help="Min meaningful digital chars before OCR fallback")
    parser.add_argument("--dpi", type=int, default=200, help="DPI for rendering scanned PDF pages")
    parser.add_argument("--model-dir", type=str, default=None, help="Optional local directory for RapidOCR ONNX models")
    args = parser.parse_args()

    try:
        if args.health:
            res = health_check()
            sys.stdout.write(json.dumps(res, ensure_ascii=False))
            sys.exit(0 if res.get("ok") else 1)

        if not args.pdf:
            raise ValueError("--pdf argument is required")

        res = process_pdf(
            pdf_path=args.pdf,
            min_chars=args.min_chars,
            dpi=args.dpi,
            model_dir=args.model_dir,
        )
        sys.stdout.write(json.dumps(res, ensure_ascii=False))
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
