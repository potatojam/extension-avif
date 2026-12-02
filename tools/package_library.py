#!/usr/bin/env python3
"""Package only the extension as a Defold library ZIP."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", nargs="?", type=Path, default=root / "build/extension-avif.zip")
    output = parser.parse_args().output.resolve()
    extension = root / "extension-avif"
    if output.is_relative_to(extension):
        parser.error(f"Choose an output path outside {extension.name}/")
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", ZIP_DEFLATED, compresslevel=9) as archive:
        archive.writestr("extension-avif/game.project", f"[project]\ntitle = extension-avif\n\n[library]\ninclude_dirs = {extension.name}\n")
        # Bob discovers native extensions in a library through explicit src/ entries.
        for path in [extension, *sorted(extension.rglob("*"))]:
            if not any(part.startswith(".") for part in path.relative_to(root).parts):
                archive.write(path, "extension-avif/" + path.relative_to(root).as_posix())
    print(output)


if __name__ == "__main__":
    main()
