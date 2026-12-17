#!/usr/bin/env python3
"""Compress a flipbook PDF and make its first pages streamable.

Run through `npm run optimize:pdf` (scripts/optimize-pdf.mjs installs the
Python dependencies in node_modules/.cache with pip and invokes this script).
"""

from __future__ import annotations

import io
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

import pikepdf
import pymupdf
from PIL import Image

TARGET_DPI = 160
JPEG_QUALITY = 76
MAX_PIXEL_DIMENSION = 2048
OPTIMIZATION_MARKER = "pdf-flipbook-optimizer-v1"
MARKER_KEY = "/FlipbookOptimized"
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TARGET = ROOT / "public" / "pdf" / "Product Catalog.pdf"


def is_optimized(path: Path) -> bool:
    try:
        with pikepdf.open(path) as pdf:
            marker = pdf.docinfo.get(MARKER_KEY)
            return str(marker) == OPTIMIZATION_MARKER if marker is not None else False
    except Exception:
        return False


def collect_page_refs(pdf: pikepdf.Pdf, node: object) -> list[object]:
    resolved = node
    if isinstance(node, pikepdf.Object) and node.is_indirect:
        resolved = pdf.get_object(node.objgen)
    if not isinstance(resolved, pikepdf.Dictionary):
        return []
    page_type = resolved.get("/Type")
    if page_type == pikepdf.Name("/Page") or "/Kids" not in resolved:
        return [node] if isinstance(node, pikepdf.Object) and node.is_indirect else []
    refs: list[object] = []
    kids = resolved.get("/Kids")
    if isinstance(kids, pikepdf.Array):
        for kid in kids:
            refs.extend(collect_page_refs(pdf, kid))
    return refs


def split_last_page_tree(pdf: pikepdf.Pdf) -> None:
    root_ref = pdf.Root.get("/Pages")
    root = pdf.get_object(root_ref.objgen) if root_ref.is_indirect else root_ref
    page_refs = collect_page_refs(pdf, root_ref)
    if len(page_refs) <= 1:
        return

    remaining = len(page_refs)
    sizes: list[int] = []
    while remaining > 6:
        sizes.append(5)
        remaining -= 5
    if remaining > 1:
        sizes.extend([remaining - 1, 1])
    else:
        sizes.append(1)

    new_kids = []
    cursor = 0
    for size in sizes:
        group_pages = page_refs[cursor : cursor + size]
        cursor += size
        group = pdf.make_indirect(
            pikepdf.Dictionary(
                {
                    "/Type": pikepdf.Name("/Pages"),
                    "/Parent": root_ref,
                    "/Count": len(group_pages),
                    "/Kids": pikepdf.Array(group_pages),
                }
            )
        )
        for page_ref in group_pages:
            page = pdf.get_object(page_ref.objgen)
            page["/Parent"] = group
        new_kids.append(group)
    root["/Kids"] = pikepdf.Array(new_kids)
    root["/Count"] = len(page_refs)


def optimize_pdf(target: Path) -> None:
    if not target.is_file():
        raise FileNotFoundError(f"PDF not found: {target}")
    if is_optimized(target):
        print(f"[optimize-pdf] skip (already optimized): {target.name}")
        return

    original_bytes = target.stat().st_size
    node_modules = ROOT / "node_modules"
    work_parent = target.parent
    if node_modules.is_dir() and node_modules.stat().st_dev == target.parent.stat().st_dev:
        work_parent = node_modules / ".cache"
        work_parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pdf-optimize-", dir=work_parent) as tmp_dir:
        work_dir = Path(tmp_dir)
        prelinear = work_dir / "prelinear.pdf"
        optimized = work_dir / "optimized.pdf"

        doc = pymupdf.open(target)
        page_count = doc.page_count
        max_rects: dict[int, tuple[float, float]] = {}
        for page_index in range(page_count):
            page = doc[page_index]
            for image in page.get_images(full=True):
                xref = image[0]
                for rect in page.get_image_rects(xref):
                    old = max_rects.get(xref)
                    if old is None:
                        max_rects[xref] = (rect.width, rect.height)
                    else:
                        max_rects[xref] = (max(old[0], rect.width), max(old[1], rect.height))

        catalog = doc.pdf_catalog()
        for xref in range(1, doc.xref_length()):
            if xref == catalog:
                continue
            try:
                kind, _ = doc.xref_get_key(xref, "Metadata")
            except Exception:
                continue
            if kind != "null":
                doc.xref_set_key(xref, "Metadata", "null")

        seen: set[int] = set()
        for page_index in range(page_count):
            page = doc[page_index]
            for image in page.get_images(full=True):
                xref, mask_xref = image[0], image[1]
                if xref in seen:
                    continue
                seen.add(xref)
                info = doc.extract_image(xref)
                img = Image.open(io.BytesIO(info["image"]))
                was_cmyk = img.mode == "CMYK"
                if img.mode not in ("RGB", "L"):
                    img = img.convert("L" if info.get("colorspace", 3) == 1 else "RGB")
                width, height = img.size
                rect_width, rect_height = max_rects.get(
                    xref, (width * 72 / TARGET_DPI, height * 72 / TARGET_DPI)
                )
                target_width = min(width, max(1, round(rect_width / 72 * TARGET_DPI)))
                target_height = min(height, max(1, round(rect_height / 72 * TARGET_DPI)))
                scale = min(
                    1.0,
                    target_width / width,
                    target_height / height,
                    MAX_PIXEL_DIMENSION / max(width, height),
                )
                new_width = max(1, round(width * scale))
                new_height = max(1, round(height * scale))
                if (new_width, new_height) != (width, height):
                    img = img.resize((new_width, new_height), Image.LANCZOS)

                buffer = io.BytesIO()
                if img.mode == "L":
                    img.save(buffer, format="JPEG", quality=JPEG_QUALITY, optimize=True)
                    doc.xref_set_key(xref, "ColorSpace", "/DeviceGray")
                else:
                    img.save(
                        buffer,
                        format="JPEG",
                        quality=JPEG_QUALITY,
                        optimize=True,
                        subsampling=2,
                    )
                    if was_cmyk:
                        doc.xref_set_key(xref, "ColorSpace", "/DeviceRGB")
                doc.update_stream(xref, buffer.getvalue(), compress=False)
                doc.xref_set_key(xref, "Width", str(new_width))
                doc.xref_set_key(xref, "Height", str(new_height))
                doc.xref_set_key(xref, "BitsPerComponent", "8")
                doc.xref_set_key(xref, "Filter", "/DCTDecode")
                doc.xref_set_key(xref, "DecodeParms", "null")
                doc.xref_set_key(xref, "Decode", "null")

                if mask_xref:
                    mask_info = doc.extract_image(mask_xref)
                    mask = Image.open(io.BytesIO(mask_info["image"]))
                    if mask.mode != "L":
                        mask = mask.convert("L")
                    if mask.size != (new_width, new_height):
                        mask = mask.resize((new_width, new_height), Image.LANCZOS)
                    doc.update_stream(mask_xref, mask.tobytes(), compress=True)
                    doc.xref_set_key(mask_xref, "Width", str(new_width))
                    doc.xref_set_key(mask_xref, "Height", str(new_height))
                    doc.xref_set_key(mask_xref, "BitsPerComponent", "8")
                    doc.xref_set_key(mask_xref, "ColorSpace", "/DeviceGray")
                    doc.xref_set_key(mask_xref, "Filter", "/FlateDecode")
                    doc.xref_set_key(mask_xref, "DecodeParms", "null")
                    doc.xref_set_key(mask_xref, "Decode", "null")
                    doc.xref_set_key(xref, "SMask", f"{mask_xref} 0 R")

        try:
            doc.subset_fonts()
        except Exception:
            pass
        doc.save(prelinear, garbage=4, deflate=True, clean=True)
        doc.close()

        with pikepdf.open(prelinear) as pdf:
            split_last_page_tree(pdf)
            pdf.docinfo[MARKER_KEY] = pikepdf.String(OPTIMIZATION_MARKER)
            pdf.save(optimized, linearize=True, compress_streams=True)

        with pymupdf.open(optimized) as check:
            if check.page_count != page_count:
                raise RuntimeError(
                    f"Page count changed during optimization: {page_count} -> {check.page_count}"
                )

        replaced = False
        for attempt in range(5):
            try:
                os.replace(optimized, target)
                replaced = True
                break
            except PermissionError:
                if attempt == 4:
                    break
                time.sleep(0.1)
        if not replaced:
            # Windows can deny renaming while a dev server or preview holds the PDF open.
            with open(optimized, "rb") as source, open(target, "wb") as destination:
                shutil.copyfileobj(source, destination)
                destination.flush()
                os.fsync(destination.fileno())
            optimized.unlink(missing_ok=True)
        print(
            f"[optimize-pdf] {target.name}: {original_bytes / 1024 / 1024:.2f} MB -> "
            f"{target.stat().st_size / 1024 / 1024:.2f} MB"
        )


def main() -> int:
    targets = [Path(arg) for arg in sys.argv[1:]] or [DEFAULT_TARGET]
    try:
        for target in targets:
            optimize_pdf(target)
    except Exception as error:
        print(f"[optimize-pdf] failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
