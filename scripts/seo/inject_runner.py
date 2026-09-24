#!/usr/bin/env python3
"""
Keyword injection worker – called non-interactively from the Next.js API route.

Usage:
    python inject_runner.py --dir <image_dir> --keywords-file <txt_file>

Output (one line per image):
    OK:<absolute_path>
    ERR:<absolute_path>:<error_message>
Final line: DONE
"""
import sys
import os
import glob
import argparse

try:
    from PIL import Image, PngImagePlugin
    import piexif
    from piexif import helper
    HAS_DEPS = True
except ImportError as _import_err:
    HAS_DEPS = False
    _MISSING = str(_import_err)


def inject_keywords(image_path: str, keywords: list[str]) -> None:
    """Inject keywords into JPEG EXIF or PNG text metadata — same logic as injector.py."""
    keywords_str = ", ".join(keywords)
    ext = os.path.splitext(image_path)[1].lower()
    img = Image.open(image_path)

    if ext in (".jpg", ".jpeg"):
        # Load existing EXIF or start fresh
        try:
            exif_dict = piexif.load(img.info.get("exif", b""))
        except Exception:
            exif_dict = {
                "0th": {}, "Exif": {}, "GPS": {},
                "Interop": {}, "1st": {}, "thumbnail": None,
            }

        # UserComment (Exif IFD 0x9286)
        exif_dict["Exif"][piexif.ExifIFD.UserComment] = helper.UserComment.dump(keywords_str)

        # ImageDescription (IFD0 0x010E)
        exif_dict["0th"][piexif.ImageIFD.ImageDescription] = keywords_str.encode("utf-8")

        # XPKeywords (IFD0 0x9C9E) — UTF-16LE; fall back to ASCII-only on error
        try:
            exif_dict["0th"][piexif.ImageIFD.XPKeywords] = keywords_str.encode("utf-16le")
        except Exception:
            safe = ", ".join(k for k in keywords if all(ord(c) < 128 for c in k))
            exif_dict["0th"][piexif.ImageIFD.XPKeywords] = safe.encode("utf-16le")

        exif_bytes = piexif.dump(exif_dict)
        img.save(image_path, "jpeg", exif=exif_bytes, quality=95)

    elif ext == ".png":
        png_info = PngImagePlugin.PngInfo()
        # Preserve existing text chunks
        for k, v in img.info.items():
            if isinstance(v, str):
                png_info.add_text(k, v)
        png_info.add_text("Keywords", keywords_str)
        img.save(image_path, "png", pnginfo=png_info)

    else:
        raise ValueError(f"Unsupported format: {ext}")

    img.close()


def main() -> None:
    if not HAS_DEPS:
        print(f"MISSING_DEPS:{_MISSING}", flush=True)
        sys.exit(1)

    parser = argparse.ArgumentParser(description="Inject SEO keywords into image metadata")
    parser.add_argument("--dir", required=True, help="Directory containing images to process")
    parser.add_argument("--keywords-file", required=True, help="Text file with keywords (one per line)")
    args = parser.parse_args()

    if not os.path.isdir(args.dir):
        print(f"ERR:DIR_NOT_FOUND:{args.dir}", flush=True)
        sys.exit(1)

    if not os.path.isfile(args.keywords_file):
        print(f"ERR:KWFILE_NOT_FOUND:{args.keywords_file}", flush=True)
        sys.exit(1)

    with open(args.keywords_file, "r", encoding="utf-8") as f:
        keywords = [line.strip() for line in f if line.strip()]

    if not keywords:
        print("ERR:NO_KEYWORDS", flush=True)
        sys.exit(1)

    image_files: list[str] = []
    for pattern in ("*.jpg", "*.jpeg", "*.png"):
        image_files.extend(glob.glob(os.path.join(args.dir, pattern)))

    if not image_files:
        print("ERR:NO_IMAGES_FOUND", flush=True)
        sys.exit(1)

    for fpath in sorted(image_files):
        try:
            inject_keywords(fpath, keywords)
            print(f"OK:{fpath}", flush=True)
        except Exception as exc:
            print(f"ERR:{fpath}:{exc}", flush=True)

    print("DONE", flush=True)


if __name__ == "__main__":
    main()
