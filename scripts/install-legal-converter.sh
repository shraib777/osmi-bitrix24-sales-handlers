#!/usr/bin/env bash
set -euo pipefail
[[ "${LEGAL_DOCUMENT_PREP_ENABLED:-false}" == true ]] || exit 0
command -v soffice >/dev/null 2>&1 && command -v tesseract >/dev/null 2>&1 && command -v pdftoppm >/dev/null 2>&1 && exit 0
[[ "$(uname -s)" == Linux ]] || exit 0
legal_root="$PWD/.legal-libreoffice"
mkdir -p "$legal_root/root" "$legal_root/lists/partial" "$legal_root/cache/archives/partial" "$legal_root/state" "$legal_root/apt-empty"
: > "$legal_root/state/status"
# Signed official distro sources/keys are retained. All mutable apt state stays
# in the build directory; --download-only never installs system packages.
cat > "$legal_root/apt.conf" <<EOF
Dir::State "$legal_root/state";
Dir::State::status "$legal_root/state/status";
Dir::State::lists "$legal_root/lists";
Dir::Cache "$legal_root/cache";
Dir::Etc::parts "$legal_root/apt-empty";
Dir::Etc::main "$legal_root/apt-empty/apt.conf";
Debug::NoLocking "true";
Acquire::Languages "none";
EOF
export APT_CONFIG="$legal_root/apt.conf"
apt-get update
# Use APT's solver rather than downloading both sides of alternative deps.
apt-get -y --download-only --no-install-recommends install libreoffice-writer libreoffice-core fonts-liberation poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-rus
# A cached previous build contains materialized registry directories. Extract
# into a fresh private root so package symlinks cannot collide with them.
rm -rf "$legal_root/root"
mkdir -p "$legal_root/root"
for legal_deb in "$legal_root"/cache/archives/*.deb; do dpkg-deb -x "$legal_deb" "$legal_root/root"; done
rm -f "$legal_root"/cache/archives/*.deb
# Debian's postinst normally materializes UCF registry files. Recreate only that
# project-local configuration; do not execute maintainer scripts on the host.
legal_share="$legal_root/root/usr/lib/libreoffice/share"
if [[ -L "$legal_share/registry" ]]; then unlink "$legal_share/registry"; fi
mkdir -p "$legal_share/registry" "$legal_root/root/etc/libreoffice/registry"
cp -a "$legal_share/.registry/." "$legal_share/registry/"
cp -a "$legal_share/.registry/." "$legal_root/root/etc/libreoffice/registry/"
mkdir -p "$legal_root/root/var/lib/libreoffice/share/prereg/bundled"
node --input-type=module - "$legal_root/root" <<'JS'
import fs from 'node:fs/promises';import path from 'node:path';
const root=process.argv[2];
async function rebase(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isSymbolicLink()){const target=await fs.readlink(p);if(target.startsWith('/')){await fs.unlink(p);await fs.symlink(path.join(root,target.slice(1)),p);}}else if(e.isDirectory())await rebase(p);else if(e.isFile()&&/(?:rc|\.ini|\.rdb|\.component|\.xcd)$/.test(e.name)){const bytes=await fs.readFile(p);if(!bytes.includes(0)){const text=bytes.toString('utf8');let relocated=text;for(const dir of ['usr','etc','var'])relocated=relocated.split('file:///'+dir+'/').join('file://'+root+'/'+dir+'/');if(relocated!==text)await fs.writeFile(p,relocated);}}}}
await rebase(root);
console.log('Legal converter: package links and bootstrap/configuration URLs relocated');
JS
cat > "$legal_root/soffice" <<EOF
#!/usr/bin/env bash
export LD_LIBRARY_PATH="$legal_root/root/usr/lib/libreoffice/program:$legal_root/root/usr/lib/x86_64-linux-gnu:$legal_root/root/lib/x86_64-linux-gnu:\${LD_LIBRARY_PATH:-}"
export FONTCONFIG_FILE="$legal_root/fonts.conf"
exec "$legal_root/root/usr/lib/libreoffice/program/soffice" "\$@"
EOF
cat > "$legal_root/fonts.conf" <<EOF
<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>$legal_root/root/usr/share/fonts</dir><dir>/usr/share/fonts</dir><cachedir>/tmp/osmi-legal-font-cache</cachedir></fontconfig>
EOF
cat > "$legal_root/tesseract" <<EOF
#!/usr/bin/env bash
export LD_LIBRARY_PATH="$legal_root/root/usr/lib/x86_64-linux-gnu:$legal_root/root/lib/x86_64-linux-gnu:\${LD_LIBRARY_PATH:-}"
export TESSDATA_PREFIX="$legal_root/root/usr/share/tesseract-ocr/5/tessdata"
export OMP_THREAD_LIMIT=1
exec "$legal_root/root/usr/bin/tesseract" "\$@"
EOF
cat > "$legal_root/pdftoppm" <<EOF
#!/usr/bin/env bash
export LD_LIBRARY_PATH="$legal_root/root/usr/lib/x86_64-linux-gnu:$legal_root/root/lib/x86_64-linux-gnu:\${LD_LIBRARY_PATH:-}"
exec "$legal_root/root/usr/bin/pdftoppm" "\$@"
EOF
chmod +x "$legal_root/soffice" "$legal_root/tesseract" "$legal_root/pdftoppm"
"$legal_root/pdftoppm" -v
"$legal_root/tesseract" --version
"$legal_root/tesseract" --list-langs > "$legal_root/ocr-languages.txt"
rg -q '^eng$' "$legal_root/ocr-languages.txt" 2>/dev/null || grep -q '^eng$' "$legal_root/ocr-languages.txt"
rg -q '^rus$' "$legal_root/ocr-languages.txt" 2>/dev/null || grep -q '^rus$' "$legal_root/ocr-languages.txt"
echo 'Legal OCR: English and Russian models verified'
"$legal_root/soffice" --headless --version
mkdir -p "$legal_root/smoke"
cat > "$legal_root/smoke/probe.fodt" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.text"><office:body><office:text><text:p>OSMI legal converter check</text:p></office:text></office:body></office:document>
EOF
"$legal_root/soffice" "-env:UserInstallation=file://$legal_root/smoke/profile" --headless --convert-to pdf --outdir "$legal_root/smoke" "$legal_root/smoke/probe.fodt"
[[ "$(head -c 5 "$legal_root/smoke/probe.pdf")" == '%PDF-' ]]
echo 'Legal converter: PDF creation verified'
rm -rf "$legal_root/smoke" "$legal_root/lists" "$legal_root/cache"
